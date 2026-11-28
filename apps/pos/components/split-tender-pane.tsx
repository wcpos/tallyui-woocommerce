import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { Platform, View } from 'react-native';
import type { ViewProps } from 'react-native';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Text, TenderPane, useTender } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import { activePlan, countsTowardPaid, planLegs, remainderEntriesMinor, roundedDue } from '@tallyui/pos';
import type { TenderAction, TenderKey, useSale } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { useIsOnline } from '../lib/online/online-status';
import { percentOfMinor } from '../lib/sale/percent-of';
import type { useTenderCancel } from '../lib/sale/use-tender-cancel';
import { PercentChips, PercentTile, PlanStrip } from './split-plan';
import { editable, physicalKey, SLOW_SAVE_NOTICE_MS, useElapsed } from './tender-pane';

/**
 * How long an offline take waits for the cashier's answer before it gives up (resolves false). The library pane never times
 * out a `beforeTake`, so a promise that never settled would lock the order's takes until a reload (desk ruling of 28 Nov, D3).
 */
export const TAKE_CONFIRM_TIMEOUT_MS = 120_000;

const noRounding = (method: PaymentMethodDescriptor): PaymentMethodDescriptor =>
  method.defaults.rounding ? { ...method, defaults: { ...method.defaults, rounding: null } } : method;

/**
 * The till's bound on a zero-due write-off (desk condition (f)): the pane writes off whatever the picked cash rounding
 * turns into a zero due, up to increment − 1 with `down`. Above half the increment the remainder stays due as plain cash.
 */
export function boundWriteOff(methods: readonly PaymentMethodDescriptor[], balanceDueMinor: number, entriesMinor = 0): readonly PaymentMethodDescriptor[] {
  return methods.map(method => {
    const rounding = method.defaults.rounding;
    if (!rounding || balanceDueMinor <= 0 || balanceDueMinor >= rounding.incrementMinor) return method;
    if (roundedDue(balanceDueMinor, method, entriesMinor).dueMinor !== 0) return method;
    return balanceDueMinor > Math.floor(rounding.incrementMinor / 2) ? noRounding(method) : method;
  });
}

/** The tender cancel with a count of voids in motion, so the split pane never auto-completes under one (D1). */
export function useVoidsInMotion(cancel: ReturnType<typeof useTenderCancel>): ReturnType<typeof useTenderCancel> & { voiding: () => boolean } {
  const count = useRef(0);
  const { removeLeg, confirmCancel } = cancel;
  const tracked = useCallback(<A extends unknown[]>(run: (...args: A) => Promise<void>) => async (...args: A) => {
    count.current++;
    try { await run(...args); } finally { count.current--; }
  }, []);
  const wrapped = useMemo(() => ({ removeLeg: tracked(removeLeg), confirmCancel: tracked(confirmCancel) }), [tracked, removeLeg, confirmCancel]);
  const voiding = useCallback(() => count.current > 0, []);
  return { ...cancel, ...wrapped, voiding };
}

/**
 * D1: the leg that brings the balance to 0 completes the sale, at most once per order, never while a save or a void is
 * in motion (then `tender-complete` stays the way to finish). `onTaken` runs before the new leg renders, so the check
 * waits for the render that holds the leg. Exported for its test.
 */
export function useAutoComplete(sale: ReturnType<typeof useSale>, voiding: () => boolean): (paymentId: string) => void {
  const latest = useRef(sale);
  latest.current = sale;
  const wanted = useRef<{ orderId: string; paymentId: string } | null>(null);
  const completed = useRef<string | null>(null);
  useEffect(() => {
    const want = wanted.current;
    if (!want) return;
    if (want.orderId !== sale.order.id) { wanted.current = null; return; }
    if (!sale.order.payments.some(leg => leg.id === want.paymentId)) return;
    wanted.current = null;
    if (sale.saving || voiding() || sale.order.balanceDueMinor !== 0 || completed.current === sale.order.id) return;
    completed.current = sale.order.id;
    void sale.complete();
  });
  return useCallback((paymentId: string) => {
    const current = latest.current;
    if (current.saving || voiding() || completed.current === current.order.id) return;
    wanted.current = { orderId: current.order.id, paymentId };
    if (current.order.payments.some(leg => leg.id === paymentId) && current.order.balanceDueMinor === 0) {
      wanted.current = null;
      completed.current = current.order.id;
      void current.complete();
    }
  }, [voiding]);
}

type Asking = { methodId: string; amountMinor: number; settle: (ok: boolean) => void };

/** The split (multi-tender) path: the library TenderPane with the app's offline confirm, keys, percent and plan strip. */
export function SplitTenderPane({ sale, methods, cashRounding, onRecordedOffline, voiding }: {
  sale: ReturnType<typeof useSale>; methods: readonly PaymentMethodDescriptor[];
  /** D7: false strips every descriptor's rounding (the shipped `TILL_CASH_ROUNDING`). */
  cashRounding: boolean;
  onRecordedOffline: (paymentId: string) => void; voiding: () => boolean;
}): JSX.Element | null {
  const formatMoney = useFormatStoreMoney();
  const fmt = (amount: number) => formatMoney({ amount, currency: sale.order.currency }) ?? '';
  const online = useIsOnline();
  const onlineNow = useRef(online);
  onlineNow.current = online;
  const base = useMemo(() => cashRounding ? methods : methods.map(noRounding), [methods, cashRounding]);
  const balance = sale.order.balanceDueMinor;
  const entries = remainderEntriesMinor(sale.order);
  const offered = useMemo(() => [...boundWriteOff(base, balance, entries)], [base, balance, entries]);
  const tenderMethods = useMemo(() => [...base], [base]);
  const { state, dispatch } = useTender(sale, tenderMethods);
  const [percent, setPercent] = useState<number | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const slow = useElapsed(sale.saving && sale.error === null, SLOW_SAVE_NOTICE_MS);
  // The pane re-runs an effect whenever `dispatch` changes, so `send` and `share` stay stable and read refs.
  const now = useRef({ percent, balance });
  now.current = { percent, balance };
  const share = useCallback((next: number) => {
    now.current.percent = next;
    setPercent(next);
    dispatch({ type: 'set-entry', minor: percentOfMinor(now.current.balance, next) });
  }, [dispatch]);
  // The pane's own actions come through here: in percent entry a key edits the share; anything else ends percent entry.
  const send = useCallback((action: TenderAction) => {
    const typed = now.current.percent;
    if (typed !== null && action.type === 'key') {
      const key: TenderKey = action.key;
      share(key === 'clear' ? 0 : key === 'backspace' ? Math.floor(typed / 10) : Math.min(100, typed * 10 + Number(key)));
      return;
    }
    if (typed !== null && action.type !== 'tender-recorded') { now.current.percent = null; setPercent(null); }
    dispatch(action);
  }, [dispatch, share]);
  const autoComplete = useAutoComplete(sale, voiding);
  const onTaken = useCallback((paymentId: string) => {
    if (!onlineNow.current) onRecordedOffline(paymentId);
    now.current.percent = null;
    setPercent(null);
    autoComplete(paymentId);
  }, [onRecordedOffline, autoComplete]);
  // D3: offline, a take waits for the cashier; the app's timeout always settles it and closes the dialog with it.
  const pendingAsk = useRef<Asking | null>(null);
  const beforeTake = useCallback(({ methodId, amountMinor }: { methodId: string; amountMinor: number }) => {
    if (onlineNow.current) return true;
    return new Promise<boolean>(resolve => {
      let done = false;
      const settle = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (pendingAsk.current === ask) pendingAsk.current = null;
        setAsking(current => current === ask ? null : current);
        resolve(ok);
      };
      const ask: Asking = { methodId, amountMinor, settle };
      const timer = setTimeout(() => settle(false), TAKE_CONFIRM_TIMEOUT_MS);
      pendingAsk.current = ask;
      setAsking(ask);
    });
  }, []);
  useEffect(() => () => pendingAsk.current?.settle(false), []);
  const pane = useRef<View>(null);
  const tender = sale.stage.kind === 'tender';
  // WCPOS v2: tender-pane.tsx:207-213.
  useEffect(() => {
    if (Platform.OS !== 'web' || !tender) return;
    const node = pane.current as unknown as HTMLElement | null;
    const active = document.activeElement;
    if (node && !(node.contains(active) && editable(active))) node.focus({ preventScroll: true });
  }, [tender]);
  const reopen = useRef(false);
  // The pane's resync on state.plan closes Split, so reopen it after that effect.
  useEffect(() => {
    if (reopen.current && state.plan === null) {
      reopen.current = false;
      dispatch({ type: 'open-split' });
    }
  });
  if (!tender) return null;
  // WCPOS v2: tender-pane.tsx:363-374.
  const keys: ViewProps & { onKeyDown: (event: KeyboardEvent<HTMLElement>) => void } = {
    tabIndex: -1, onKeyDown: event => {
      const { key, metaKey, ctrlKey, altKey, target } = event;
      const name = physicalKey(key);
      if (sale.saving || asking || metaKey || ctrlKey || altKey || editable(target) || name === undefined) return;
      event.preventDefault();
      send({ type: 'key', key: name });
    },
  };
  // The plan strip reads the legs the pane's plan counts (its `before` ids, else `from`).
  const captured = sale.order.payments.filter(countsTowardPaid);
  const titleOf = (leg: (typeof captured)[number]) => base.find(m => m.id === (leg.methodId ?? leg.method))?.title ?? (leg.method === 'cash' ? 'Cash' : 'Card');
  const before = state.plan?.before;
  const since = (before ? captured.filter(leg => !before.includes(leg.id)) : captured.slice(state.plan?.from ?? 0))
    .map(leg => ({ title: titleOf(leg), minor: leg.amountMinor }));
  const plan = activePlan(state.plan, since.length, balance);
  const planned = plan ? planLegs(plan, since, balance) : null;
  // WCPOS v2: tender-pane.tsx:285-334. The library pane has no "less than planned" hint, so the app keeps it (B-2b H1).
  let hint = '';
  if (planned && percent === null && state.entryMinor > 0 && state.entryMinor < planned.thisPaymentMinor) {
    const short = `Less than planned · ${fmt(planned.thisPaymentMinor - state.entryMinor)} moves to`;
    const toCome = planned.legs.filter(leg => leg.state === 'todo').length;
    hint = toCome === 2 ? `${short} payments ${planned.label.n + 1} and ${planned.label.n + 2}`
      : toCome > 2 ? `${short} the next ${toCome} payments` : `${short} the next payment`;
  }
  const taken = captured.map(leg => ({ title: titleOf(leg), minor: leg.amountMinor }));
  const held = sale.saving || asking !== null;
  const method = asking ? base.find(m => m.id === asking.methodId)?.title ?? '' : '';
  return <View ref={pane} testID="split-tender" className="web:outline-none" {...(Platform.OS === 'web' ? keys as ViewProps : {})}>
    <TenderPane sale={sale} state={state} dispatch={send} methods={offered} back={false} ledger={false}
      beforeTake={beforeTake} onTaken={onTaken} offline={!online} />
    {balance > 0 && <View testID="tender-split-extras" className="w-full flex-row flex-wrap justify-center gap-2 px-4">
      {state.splitView && !plan && percent === null && <PercentTile disabled={held} onPress={() => share(0)} />}
      {percent !== null && <>
        <PercentChips percent={percent} disabled={held} onPick={share} />
        <Text testID="tender-percent-hint" className="w-full text-center text-sm text-muted-foreground">{`${percent} % of ${fmt(balance)} · type another share`}</Text>
      </>}
      {planned && <PlanStrip legs={planned.legs} taken={taken} paidMinor={taken.reduce((sum, row) => sum + row.minor, 0)} fmt={fmt} disabled={held}
        onChange={() => {
          reopen.current = true;
          send({ type: 'clear-plan', balanceMinor: balance });
        }} />}
      {hint ? <Text testID="tender-plan-hint" className="w-full text-center text-sm text-muted-foreground">{hint}</Text> : null}
    </View>}
    {/* WCPOS v2: tender-pane.tsx:587-591, core.json pos_checkout.store_not_answering. */}
    {slow ? <Text testID="checkout-save-slow" className="text-center text-sm text-warning-text">The store isn't answering. Keep waiting.</Text> : null}
    {/* WCPOS v2: use-confirm.tsx:46-63; the amount is the one the pane will record. */}
    {asking && <AlertDialog open onOpenChange={next => { if (!next) queueMicrotask(() => asking.settle(false)); }}>
      <AlertDialogContent testID="checkout-offline-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{`Take ${fmt(asking.amountMinor)} in ${method} while offline?`}</AlertDialogTitle>
          <AlertDialogDescription>The sale is held on this device and sent when the store is back. If the store refuses it, the sale appears under Needs attention in Orders.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild onPress={() => asking.settle(false)}><Button variant="outline" testID="checkout-offline-cancel"><Text>Cancel</Text></Button></AlertDialogCancel>
          <AlertDialogAction asChild onPress={() => asking.settle(true)}><Button testID="checkout-offline-confirm"><Text>{`Take ${fmt(asking.amountMinor)} in ${method}`}</Text></Button></AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </View>;
}
