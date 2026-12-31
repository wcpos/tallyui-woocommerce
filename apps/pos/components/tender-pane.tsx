import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { Platform, Pressable, TextInput, View } from 'react-native';
import type { ViewProps } from 'react-native';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Loader, Text } from '@tallyui/components';
import { minorUnitDigits, type PaymentMethodDescriptor } from '@tallyui/core';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { appliedMinor, changeMinor, initTenderState, isInMotion, legStatus, quickTenderedAmounts, tenderReducer } from '@tallyui/pos';
import type { TenderAction, TenderKey, TenderState, useSale } from '@tallyui/pos';
import { useIsOnline } from '../lib/online/online-status';
import { usePaneFocus } from '../lib/sale/use-pane-focus';
import { SCAN_CLEARED, useDueAgainClearsAmount, useScanClearsAmount, useScanEnds, type ScanEnds } from '../lib/scan/use-scan-clears-amount';
import { filterChipClassName, filterChipTextClassName } from './catalogue-filter-chips';
import { CardIcon, RegisterIcon } from './icons';

/** What the app knows of the single-payment path's two tiles; the title is the store's. The connector maps cash to pos_cash and external to pos_card. */
const METHODS = [
  { id: 'pos_cash', method: 'cash', givesChange: true },
  { id: 'pos_card', method: 'external', givesChange: false },
] as const;
/** WCPOS v2's keypad: no decimal key, digits shift in from the right in minor units. */
const KEY_ROWS: TenderKey[][] = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['clear', '0', 'backspace']];
// WCPOS v2: tender-pane.tsx:188-194.
const PHYSICAL_KEYS: Record<string, TenderKey> = { Backspace: 'backspace', Clear: 'clear' };
// WCPOS v2: tender-pane.tsx:188-194.
export function physicalKey(key: string): TenderKey | undefined { return /^[0-9]$/.test(key) ? key as TenderKey : PHYSICAL_KEYS[key]; }
// WCPOS v2: tender-pane.tsx:188-194.
export function editable(node: unknown): boolean {
  return typeof Element !== 'undefined' && node instanceof Element && node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;
}
// Keys that neither end a scanned code nor are part of it (the library pane's list).
const MODIFIER_KEYS = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|NumLock|Dead|Process|Unidentified)$/;
/** Swallows a scanned code's Enter, which would press the focused tile and lift a refused amount. In capture: Pressable stops Enter.
 * It also keeps a held Enter from pressing on: a browser clicks a button on every repeated Enter. */
export function useScanEnterGuard(refused: boolean | undefined): (event: KeyboardEvent<HTMLElement>) => void {
  // A digit was typed, and since then only characters other than Space: a code may end in a letter or a sign.
  const digitLast = useRef(false);
  return event => {
    const { key, metaKey, ctrlKey, altKey, target } = event;
    if (key === 'Enter') {
      if (event.repeat && !editable(target)) event.preventDefault();
      if (!refused || !digitLast.current || editable(target)) return;
      event.preventDefault();
      event.stopPropagation();
    } else if (metaKey || ctrlKey || altKey || MODIFIER_KEYS.test(key)) return;
    else if (key.length > 1 || key === ' ') digitLast.current = false;
    else if (/^[0-9]$/.test(key) && !editable(target)) digitLast.current = true;
  };
}
// WCPOS v2: tender-figures.ts:25.
const QUICK_TENDER_STEPS = [5, 10, 50] as const;
/** order.create's bound on `payments[].reference`, in UTF-16 units: a typed reference never goes past what finalize keeps. */
const REFERENCE_MAX = 255;
// WCPOS v2: tender-pane.tsx:46-58. Long enough that a normal save never shows it, short enough that a cashier is not left guessing.
export const SLOW_SAVE_NOTICE_MS = 4_000;
/** True once `active` has held for `ms`; it resets when `active` changes. Exported for its test. */
export function useElapsed(active: boolean, ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  // A timer is an external system; this effect only arms and releases that timer.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setElapsed(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) { setWasActive(active); setElapsed(false); }
  return active && elapsed;
}

/** Match the library's card preset calculation. A refunded partial stays held with status failed and holds no money. */
export function heldMinor(sale: Pick<ReturnType<typeof useSale>, 'order' | 'tenderHeld'>): number {
  return sale.order.payments.reduce((sum, p) => sum + (sale.tenderHeld(p.id) && legStatus(p) !== 'voided' && !p.partial?.resolution ? p.amountMinor : 0), 0);
}

/** The stock refuses only a sale's first payment: checkout is then the only way to finish or cancel. Card's preset is not held, so it does not count. */
export function useStockStop(sale: ReturnType<typeof useSale>, stop: string | undefined) {
  const now = useRef({ sale, stop });
  now.current = { sale, stop };
  const [refused, setRefused] = useState(false);
  /** Asked at every take; it notes the refusal, whose text goes by itself when the stock is back. */
  const refuses = useCallback(() => {
    const { sale, stop } = now.current;
    const refuse = stop !== undefined && heldMinor(sale) === 0 && !sale.order.payments.some(isInMotion);
    setRefused(refuse);
    return refuse;
  }, []);
  return { refuses, text: refused ? stop : undefined };
}

/** The single pane's save. Called above the wide and the phone layout, so a layout change loses neither what was tendered nor a running save. */
export function useSingleSave(sale: ReturnType<typeof useSale>) {
  const { id } = sale.order;
  const [last, setLast] = useState<{ orderId: string; state: TenderState; reference: string }>();
  // `saving` and `error` both outlive a failed save, and an error can stand while a first save runs: only this tells the two apart.
  const [running, setRunning] = useState<string>();
  /** Without an entry nothing was taken, so nothing is kept. */
  const complete = (entry?: { state: TenderState; reference: string }) => {
    setLast(entry && { orderId: id, ...entry });
    setRunning(id);
    void sale.complete().finally(() => setRunning(now => now === id ? undefined : now));
  };
  return { kept: sale.saving && last?.orderId === id ? last : undefined, completing: running === id, complete };
}

/**
 * WCPOS v2's tender pane for a store that takes one payment at checkout: tiles, keypad, change or refusal hint, one commit.
 * A restored sale may hold payments already: it then takes the rest, or completes a sale paid in full.
 * The multi-tender (split) path is the library pane, in `split-tender-pane.tsx`.
 */
export function TenderPane({ sale, methods, voiding, singleSave, scanEnds, stockStop, storageRefuses }: {
  sale: ReturnType<typeof useSale>;
  /** The caller's, which outlives this pane; without one the pane keeps its own. */
  singleSave?: ReturnType<typeof useSingleSave>;
  /** The till's scan detector, on the same terms. */
  scanEnds?: ScanEnds;
  voiding?: () => boolean;
  /** `useSinglePaymentMethods`' rows, or Cash alone to complete a sale paid in full or free; never empty. */
  methods: readonly PaymentMethodDescriptor[];
  stockStop?: string;
  /** True, with a toast, while the local database is stopped (`useStorageStop`). */
  storageRefuses?: () => boolean;
}): JSX.Element | null {
  const tiles = methods.map(({ id, title }) => ({ ...METHODS.find(m => m.id === id)!, title }));
  const opening = tiles.find(m => sale.stage.kind === 'tender' && m.method === sale.stage.method) ?? tiles[0];
  const [chosen, setChosen] = useState(opening.id);
  const own = useSingleSave(sale);
  // Here, not in the entry: it is drawn anew when its tile goes, and a scan can be half way then.
  const ownEnds = useScanEnds(!scanEnds);
  const [count, setCount] = useState(0);
  /** The pane itself changed the method: until the cashier presses something in the payment, typed keys do nothing (#908). */
  const [gone, setGone] = useState<MethodGone>();
  const tendering = sale.stage.kind === 'tender';
  if (gone && (!tendering || gone.orderId !== sale.order.id)) setGone(undefined);
  /** The chosen tile's title as last drawn: the store's new list no longer has it. */
  const title = useRef(opening.title);
  const tile = tiles.find(m => m.id === chosen);
  if (tile) title.current = tile.title;
  else {
    const due = tendering && !sale.saving && sale.order.totalMinor - heldMinor(sale) > 0;
    setGone(due ? { orderId: sale.order.id, from: title.current, to: opening.title } : undefined);
    setChosen(opening.id);
    setCount(count + 1);
    return null;
  }
  return <PaymentEntry key={count} sale={sale} voiding={voiding} singleSave={singleSave ?? own} scanEnds={scanEnds ?? ownEnds} tiles={tiles} opening={opening} onPick={setChosen}
    stockStop={stockStop} storageRefuses={storageRefuses}
    gone={gone} onPressed={() => setGone(undefined)} />;
}

type Tile = (typeof METHODS)[number] & { title: string };
type MethodGone = { orderId: string; from: string; to: string };
function PaymentEntry({ sale, voiding, singleSave: { kept, completing, complete }, scanEnds, tiles, opening, onPick, gone, onPressed, stockStop, storageRefuses }: {
  sale: ReturnType<typeof useSale>; voiding?: () => boolean;
  singleSave: ReturnType<typeof useSingleSave>; scanEnds: ScanEnds; tiles: Tile[]; opening: Tile; onPick: (id: Tile['id']) => void;
  gone?: MethodGone; onPressed: () => void;
  stockStop?: string; storageRefuses?: () => boolean;
}): JSX.Element | null {
  const formatMoney = useFormatStoreMoney();
  // The till takes one payment here, for what the payments a restored sale brought back leave to pay (balanceDueMinor is 0
  // once card presets its payment).
  const paid = heldMinor(sale);
  const balance = sale.order.totalMinor - paid;
  const settled = balance <= 0 && (paid > 0 || sale.order.totalMinor === 0);
  /** Then there is no money entry: only the button and Close. */
  const nothingDue = balance <= 0;
  const from = tiles.some(m => m.id === kept?.state.methodId) ? kept : undefined;
  const [state, send] = useReducer(tenderReducer,
    { methodId: opening.id, balanceMinor: balance },
    start => from?.state ?? initTenderState(start));
  const [reference, setReference] = useState(from?.reference ?? '');
  /** What the offline question asked to take: method, amount and balance. */
  const [asking, setAsking] = useState<string | false>(false);
  const [cartChanged, setCartChanged] = useState(false);
  const stock = useStockStop(sale, stockStop);
  const online = useIsOnline();
  // WCPOS v2: tender-pane.tsx:106. Only a save in flight counts: a failed one already says so through Retry and its error.
  const slow = useElapsed(sale.saving && sale.error === null, SLOW_SAVE_NOTICE_MS);
  const failed = sale.saving && sale.error !== null && !sale.canContinue && !completing;
  const taking = useRef(false);
  /** The sale as last drawn, for a take whose press began before it. */
  const saleNow = useRef(sale);
  saleNow.current = sale;
  useEffect(() => { taking.current = false; }, [sale.order.payments.length]);
  const pane = useRef<View>(null);
  const tender = sale.stage.kind === 'tender';
  // Tiles that came with Try again may not have the method the tender started with: start it with theirs, as a tile press does.
  useEffect(() => {
    if (sale.stage.kind === 'tender' && sale.stage.method !== opening.method) sale.startTender(opening.method);
  }, []);
  usePaneFocus(pane, tender);
  const onKeyDownCapture = useScanEnterGuard(state.entryRefused);
  // The take adds its payment before the save, and every payment taken here ends the sale: the order alone names the payment.
  const { scanned, typed, dispatch } = useScanClearsAmount({ active: tender, busy: sale.saving || completing || asking !== false,
    payment: sale.order.id, dispatch: send, scanEnds });
  // This pane does not follow the balance, so an amount nobody typed stands too.
  useDueAgainClearsAmount(balance, state.entryMinor !== 0, dispatch);
  const pressAmount = (action: TenderAction) => { onPressed(); dispatch(action); };
  const { stage } = sale;
  if (stage.kind !== 'tender') return null;

  const method = tiles.find(m => m.id === state.methodId)!;
  const entry = nothingDue ? balance : state.entryMinor;
  const applied = appliedMinor(entry, balance);
  const dp = minorUnitDigits(sale.order.currency);
  const quick = method.givesChange ? quickTenderedAmounts(applied, QUICK_TENDER_STEPS.map(step => step * 10 ** dp)) : [];
  const change = changeMinor(entry, applied, method.givesChange);
  const noChange = !method.givesChange && entry > balance;
  const fmt = (amount: number) => formatMoney({ amount, currency: sale.order.currency }) ?? '';
  // WCPOS v2: tender-pane.tsx:302-306, 334.
  const hint = state.entryRefused ? 'That number is too large. Clear it to type an amount.'
    : noChange ? `Only ${fmt(balance)} is due — ${method.title} can't give change`
    : entry > 0 && applied < balance ? `Part payment · ${fmt(balance - applied)} left after this` : '';

  const toTake = [method.id, applied, balance].join();
  // WCPOS v2: use-tender-flow.ts:853-872. Offline every tile settles later, so a press with money due asks first;
  // the gate is held across the question, so a second press cannot open a second prompt.
  function press() {
    onPressed();
    if (taking.current || voiding?.()) return;
    // Not for Try again: that payment is taken, and it only writes the finished sale once more.
    if (!failed && storageRefuses?.()) return;
    // Nothing is taken now, so there is no payment to set and no offline question.
    // After a failed save the library still holds the finished sale and sends that same one again.
    if (settled || failed) { complete(settled ? undefined : { state, reference }); return; }
    if (stock.refuses()) return;
    if (!online && balance > 0) { taking.current = true; setAsking(toTake); return; }
    take();
  }
  const cancelOffline = () => { taking.current = false; setAsking(false); };
  const confirmOffline = () => {
    cancelOffline();
    setCartChanged(asking !== toTake);
    if (asking === toTake) take();
  };

  function take() {
    // Another order finished this sale and holds the customer's payment: it takes no more.
    if (taking.current || voiding?.() || saleNow.current.finishedElsewhere) return;
    if (storageRefuses?.() || stock.refuses()) return;
    // Cash carries the amount tendered; finalize caps it at the total and works out the change.
    if (method.method === 'cash') sale.setTender({ method: 'cash', amountMinor: state.entryMinor });
    else sale.setTender({ method: 'external', amountMinor: applied, ...(reference ? { reference } : {}) });
    complete({ state, reference });
  }

  // WCPOS v2: tender-pane.tsx:363-374.
  const keys: ViewProps & Record<'onKeyDown' | 'onKeyDownCapture', (event: KeyboardEvent<HTMLElement>) => void> = {
    tabIndex: -1, onKeyDownCapture, onKeyDown: event => {
      const { key, metaKey, ctrlKey, altKey, target } = event;
      const name = physicalKey(key);
      if (sale.saving || asking || metaKey || ctrlKey || altKey || editable(target) || name === undefined) return;
      event.preventDefault();
      // Digits typed now would stand in the entry once a held payment is removed.
      if (nothingDue || gone) return;
      if (name.length === 1 && !state.entryRefused) typed();
      dispatch({ type: 'key', key: name });
    },
  };
  return <View ref={pane} dataSet={{ print: 'hide' }} testID="checkout-tender" className="gap-4 p-4 web:outline-none"
    {...(Platform.OS === 'web' ? keys as ViewProps : {})}>
    {sale.finishedElsewhere ? <Text accessibilityRole="alert" testID="checkout-finished-elsewhere" className="text-destructive">{sale.finishedElsewhere}</Text> : null}
    {/* WCPOS v2: tender-pane.tsx:415-429. */}
    <View className="flex-row items-center justify-center gap-2">
      <Text testID="checkout-label" className="text-center text-sm text-muted-foreground">
        To pay{entry !== balance ? <>{' '}<Text testID="checkout-balance" className="tabular-nums">{fmt(balance)}</Text></> : null}
      </Text>
      {/* WCPOS v2: tender-pane.tsx:430-434. */}
      {!online && <Text testID="checkout-offline" className="text-xs text-warning-text">Offline</Text>}
    </View>
    {change > 0 ? <>
      {/* WCPOS v2: tender-pane.tsx:437-449; change is the ok tone. */}
      <Text testID="checkout-entry-hint" className="text-center text-3xl font-semibold text-success">{`Change ${fmt(change)}`}</Text>
      <Text testID="checkout-tendered-line" className="text-center text-base text-muted-foreground">Tendered <Text testID="checkout-entry" className="tabular-nums">{fmt(entry)}</Text>
        {sale.order.totalMinor !== balance ? ` · Total ${fmt(sale.order.totalMinor)}` : ''}</Text>
    </> : <>
      <Text testID="checkout-entry" className={`text-center text-4xl font-semibold tabular-nums text-foreground ${state.entryDirty ? '' : 'opacity-70'}`}>{fmt(entry)}</Text>
      {!nothingDue && <Text testID="checkout-entry-hint" className={`min-h-6 text-center ${noChange ? 'text-warning-text' : 'text-muted-foreground'}`}>{hint}</Text>}
    </>}
    {scanned && !nothingDue && <Text testID="checkout-scan-cleared" accessibilityRole="alert" className="text-center text-warning-text">{SCAN_CLEARED}</Text>}
    {gone && !nothingDue && <Text testID="checkout-method-gone" accessibilityRole="alert" className="text-center text-warning-text">
      {`${gone.from} was removed from the payment methods, so this payment was changed to ${gone.to}. Press a payment method before typing an amount.`}</Text>}
    {!nothingDue && <>
    {/* WCPOS v2: tender-pane.tsx:475-483 draws the method tiles under the figure and its hint, before the quick amounts. */}
    <View className="flex-row gap-2">
      {tiles.map(m => {
        const selected = m.id === state.methodId;
        return <Pressable key={m.id} accessibilityRole="button" testID={`checkout-method-${m.id}`} disabled={sale.saving}
          aria-selected={selected} accessibilityState={{ selected }}
          className={`flex-1 items-center gap-1 rounded-lg border px-4 py-3 ${selected ? 'border-primary bg-muted' : 'border-border bg-card'}`}
          onPress={() => {
            onPressed();
            onPick(m.id);
            dispatch({ type: 'pick-method', methodId: m.id, prefillMinor: balance, readerId: null });
            if (m.method !== stage.method) sale.startTender(m.method);
            if (m.method === 'cash') setReference('');
          }}>
          {/* WCPOS v2: tender-pane.tsx:280 draws methodIcon (:1030) above the title: register for cash, card for the rest; 18 px (icon/index.tsx:27). */}
          {m.method === 'cash'
            ? <RegisterIcon testID={`checkout-method-icon-${m.id}-register`} size={18} strokeWidth={1.5} className="text-foreground" />
            : <CardIcon testID={`checkout-method-icon-${m.id}-card`} size={18} strokeWidth={1.5} className="text-foreground" />}
          <Text className="text-base font-semibold text-foreground">{m.title}</Text>
          {/* WCPOS v2: tender-pane.tsx MethodStatus (ADR 0040 rule 1): a tile taken offline says it is sent later, and the risk. */}
          {!online && <View testID={`checkout-method-sent-later-${m.id}`}>
            <Text className="text-center text-xs text-warning-text">Sent when back online</Text>
            <Text className="text-center text-xs text-warning-text">Store may refuse</Text>
          </View>}
        </Pressable>;
      })}
    </View>
    {/* WCPOS v2: tender-pane.tsx:721 and 893-918. */}
    <View testID="checkout-helpers" className="w-full flex-row flex-wrap justify-center gap-2">
      {quick.map(minor => <Pressable key={minor} accessibilityRole="button" testID={`checkout-quick-${minor / 10 ** dp}`}
        className={filterChipClassName(false)} disabled={sale.saving} onPress={() => pressAmount({ type: 'set-entry', minor })}>
        <Text className={filterChipTextClassName(false)}>{fmt(minor)}</Text>
      </Pressable>)}
      <Pressable accessibilityRole="button" testID={method.givesChange ? 'checkout-quick-exact' : 'checkout-quick-balance'}
        className={filterChipClassName(false)} disabled={sale.saving} onPress={() => pressAmount({ type: 'set-entry', minor: balance })}>
        <Text className={filterChipTextClassName(false)}>
          {method.givesChange ? `Exact ${fmt(balance)}` : state.entryMinor === balance ? 'Full balance' : `Full balance ${fmt(balance)}`}
        </Text>
      </Pressable>
    </View>
    </>}
    {/* WCPOS v2: tender-pane.tsx:587-591, core.json pos_checkout.store_not_answering; v2's text-warning-text; v2's pane centres it (:383); v2's copy also says "or go back to the cart", dropped here because Back is refused while the save is in flight (front desk ruling, 18 Nov). */}
    {slow ? <Text testID="checkout-save-slow" className="text-center text-sm text-warning-text">The store isn't answering. Keep waiting.</Text> : null}
    {!nothingDue && <>
    <View testID="checkout-keypad" className="gap-2">
      {KEY_ROWS.map(row => <View key={row.join()} className="flex-row gap-2">
        {row.map(key => <Pressable key={key} accessibilityRole="button" testID={`checkout-keypad-key-${key}`} disabled={sale.saving}
          accessibilityLabel={key === 'clear' ? 'C' : key === 'backspace' ? 'Delete last digit' : key}
          className="min-h-12 flex-1 items-center justify-center rounded-lg bg-muted" onPress={() => pressAmount({ type: 'key', key })}>
          <Text className="text-xl font-semibold text-foreground">{key === 'clear' ? 'C' : key === 'backspace' ? '⌫' : key}</Text>
        </Pressable>)}
      </View>)}
    </View>
    {method.method === 'external' ? <TextInput accessibilityLabel="Terminal reference" placeholder="Terminal reference" maxLength={REFERENCE_MAX}
      value={reference} onChangeText={setReference} editable={!sale.saving} className="rounded-md border border-border px-3 py-2 text-foreground" /> : null}
    </>}
    <Button size="lg" testID="checkout-commit" disabled={!failed && (sale.saving || (!settled && (!!sale.finishedElsewhere || applied <= 0 || applied < balance || noChange)))} onPress={press}>
      {/* WCPOS v2: tender-pane.tsx:1055-1072 (loading while saving), button/index.tsx:258-266 (a Loader before the label). */}
      {sale.saving && !failed ? <Loader size="sm" testID="checkout-commit-spinner" /> : null}
      <Text>{failed ? 'Try again' : sale.saving ? 'Saving order…' : settled ? 'Complete sale' : `Take ${fmt(applied)} in ${method.title}`}</Text>
    </Button>
    {sale.error && sale.error !== sale.finishedElsewhere ? <Text accessibilityRole="alert" className="text-destructive">{sale.error}</Text> : null}
    {cartChanged ? <Text accessibilityRole="alert" testID="checkout-cart-changed" className="text-destructive">The cart changed. Check the amount, then take the payment again.</Text> : null}
    {stock.text ? <Text accessibilityRole="alert" testID="checkout-stock-stop" className="text-destructive">{stock.text}</Text> : null}
    {sale.canContinue ? <>
      <Text className="text-foreground">This sale is stored and will be sent. Continue to the next sale.</Text>
      <Pressable accessibilityRole="button" onPress={() => sale.continueSale()} className="rounded-md bg-primary px-4 py-3">
        <Text className="text-center font-semibold text-primary-foreground">Continue</Text>
      </Pressable>
    </> : null}
    {/* WCPOS v2: use-confirm.tsx:46-63; the amount is the one that will be recorded, not the keyed entry. */}
    {asking && <AlertDialog open onOpenChange={next => { if (!next) cancelOffline(); }}>
      <AlertDialogContent testID="checkout-offline-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{`Take ${fmt(applied)} in ${method.title} while offline?`}</AlertDialogTitle>
          <AlertDialogDescription>The sale is held on this device and sent when the store is back. If the store refuses it, the sale appears under Needs attention in Orders.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild onPress={cancelOffline}><Button variant="outline" testID="checkout-offline-cancel"><Text>Cancel</Text></Button></AlertDialogCancel>
          <AlertDialogAction asChild onPress={confirmOffline}><Button testID="checkout-offline-confirm"><Text>{`Take ${fmt(applied)} in ${method.title}`}</Text></Button></AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </View>;
}
