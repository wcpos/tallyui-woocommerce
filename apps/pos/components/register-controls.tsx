import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import type { RxCollection } from 'rxdb';
import { RegisterMovementStrandedError, RegisterSessionClosedError, RegisterSessionRequiredError, type PosOrder } from '@tallyui/pos';
import { ClosureSheet, RegisterColumn, RegisterCount, RegisterPanel, Skeleton, Switch, Text } from '@tallyui/components';
import { Portal } from '@tallyui/primitives';
import { useSession } from '../lib/auth/session-context';
import { cashierNameFor, deviceCashiers } from '../lib/auth/cashier-name';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { useRegister } from '../lib/register/register-context';
import { printReceipt } from '../lib/receipts/print-receipt';
import { toast } from '../lib/toast/toast';
import { SavedMark, savedKeys, useMarkSaved } from './settings/settings-form';
import { ClosurePrint } from './closure-print';
import { CountNotices, useUnsyncedSales } from './count-notices';
import { REGISTER_DOCS_URL } from './docs-link';
import { PrintSheet } from './print-sheet';

const MOVEMENT_NAMES = { paid_in: 'Paid in', paid_out: 'Paid out', no_sale: 'No sale' };

/** `inset` false drops the p-4 a settings group wants (the cart settings sheet's plain rows have none). */
export function RegisterSwitch({ inset = true }: { inset?: boolean }) {
  const register = useRegister();
  // Settings › General's Saved mark; outside a SavedFieldProvider both are the context default's no-ops.
  const markSaved = useMarkSaved();
  if (!register) return null;
  return (
    <View testID="register-switch-row" className={inset ? 'flex-row items-center gap-3 p-4' : 'flex-row items-center gap-3'}>
      <Switch size="sm" checked={register.setting} accessibilityLabel="Use register sessions" onCheckedChange={on => {
        register.setSetting(on);
        markSaved(savedKeys({ register: register.setting }, { register: on }));
      }} />
      <View className="flex-1 gap-1">
        {/* The mark follows the key on its line, as barcode's Sound theme row (v2 property-row/index.tsx:150-178). */}
        <View className="flex-row items-center gap-x-2">
          <Text>Use register sessions</Text>
          <SavedMark name="register" />
        </View>
        <Text className="text-muted-foreground text-sm">A session starts with a counted float, records cash paid in and out, and closes with a count that shows any difference.</Text>
      </View>
    </View>
  );
}

/** v2 draws the opening card in a ScrollView; the cart and the count scroll by themselves. */
function OpeningScroll({ opening, children }: { opening: boolean; children: ReactNode }) {
  if (!opening) return <>{children}</>;
  return <ScrollView testID="open-register-scroll" className="flex-1" contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}

export function RegisterControls({ currency, storeName, locale, cartEmpty, children, panelOpen: controlledOpen, onPanelOpenChange, openCarts = 0, orders }: {
  currency: string; storeName: string; locale?: string; cartEmpty: boolean; children: ReactNode;
  /** Given together, the parent controls the panel (the cashier sheet's drawer door opens it); otherwise the panel keeps its own state. */
  panelOpen?: boolean; onPanelOpenChange?: (open: boolean) => void;
  /** What the count's notices tell: the carts still open, and the orders its unsent sales are read from. */
  openCarts?: number; orders?: RxCollection<PosOrder> | null;
}) {
  const formatMoney = useFormatStoreMoney();
  const register = useRegister();
  const unsynced = useUnsyncedSales(orders, register?.session?.id);
  const auth = useSession() as ReturnType<typeof useSession> | null;
  const opener = auth && register?.session?.opened_by
    ? cashierNameFor(deviceCashiers(auth.session, auth.cashiers), register.session.opened_by) : undefined;
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = controlledOpen !== undefined && onPanelOpenChange !== undefined;
  const panelOpen = controlled ? controlledOpen : ownOpen;
  const setPanelOpen = controlled ? onPanelOpenChange : setOwnOpen;
  const [showClosure, setShowClosure] = useState(false);
  const [showXReport, setShowXReport] = useState(false);
  const [printed, setPrinted] = useState(false);
  const [xPrint, setXPrint] = useState(0);
  const printXReport = () => setXPrint(n => n + 1);
  // A print that has not run yet goes with its sheet: later it would print the page without the document.
  const closeXReport = () => { setShowXReport(false); setXPrint(0); };
  const hadCounting = useRef(false);
  useEffect(() => {
    if (!register?.session || showClosure || register.blind) closeXReport();
  }, [register?.session, showClosure, register?.blind]);
  useEffect(() => {
    if (!xPrint) return;
    // Portal publishes to its host in an effect; print after that DOM update.
    const timer = setTimeout(() => {
      const failure = printReceipt('report');
      setXPrint(0);
      if (failure) toast({ type: 'error', title: failure });
      else setPrinted(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [xPrint]);
  useEffect(() => {
    if (register?.session?.status === 'counting') {
      hadCounting.current = true;
    } else if (register?.session?.status === 'open' || !register?.enabled) {
      hadCounting.current = false;
    } else if (hadCounting.current && !register.session && register.lastClosure) {
      // Remember counting across the closed snapshot before the closure is written.
      setShowClosure(true);
      hadCounting.current = false;
    }
  }, [register?.enabled, register?.session?.status, register?.lastClosure]);
  // An unbound till never draws the cart: with no register there is no session to sell in.
  if (!register?.enabled && !register?.unbound) return <>{children}</>;
  // The X-report's sheet and its print document are mounted together, so the browser's own print command prints it too.
  const xReport = showXReport && !showClosure && !register.blind && register.session && {
    kind: 'x' as const, closure: register.session, expected: register.expected, storeName, currency, locale,
    registerName: register.registerName ?? 'This till',
    resolveCashierName: (id: string) => cashierNameFor(deviceCashiers(auth?.session ?? null, auth?.cashiers ?? []), id),
  };
  // v2 open-register-card.tsx:62-70: the toast follows the cashier's own open, once openSession resolves
  // (core.json register.register_open_toast); a reload's hydration never calls it, so it never toasts.
  const withToasts = { ...register, actions: { ...register.actions, openSession: async (input: Parameters<typeof register.actions.openSession>[0]) => {
    const doc = await register.actions.openSession(input);
    toast({ title: `✓ Register open · float ${formatMoney({ amount: input.countedFloatMinor, currency }, locale) ?? ''}`, type: 'success' });
    return doc;
  },
  // v2 register-panel.tsx:778-797: a recorded movement is named with an Undo of that row; a blind cashier sees no amount.
  recordMovement: async (input: Parameters<typeof register.actions.recordMovement>[0]) => {
    const row = await register.actions.recordMovement(input);
    const name = MOVEMENT_NAMES[input.type];
    const amount = register.blind || input.type === 'no_sale' ? '' : ` ${formatMoney({ amount: input.amountMinor, currency }, locale) ?? ''}`;
    const undo = () => register.actions.voidMovement(row.id).catch((error: unknown) => {
      // The undo was written; the session closed while it was saved.
      if (error instanceof RegisterMovementStrandedError) {
        toast({ type: 'warning', title: `${name} was undone.`, description: error.message });
        return;
      }
      // These two errors' messages are codes, not sentences.
      const notOpen = error instanceof RegisterSessionRequiredError || error instanceof RegisterSessionClosedError;
      toast({ type: 'error', title: `${name} was not undone.`, description: notOpen
        ? 'The register is being counted or is closed. During a count, press Back to selling, then undo it in the register panel.'
        : error instanceof Error ? error.message : String(error) });
    });
    toast({ title: `${name}${amount}`, type: 'success', action: { label: 'Undo', onPress: () => { void undo(); } } });
    return row;
  } } };
  return (
    <View className="flex-1" dataSet={showClosure || xReport ? { print: 'hide' } : undefined}>
      {/* No row of its own over the column: v2 draws one bar over the cart (cart/index.tsx RegisterBar), so the
          register's pill is RegisterBarShell's and the way into the panel is the cashier sheet's drawer door.
          registerName only when the store has more than one register: with a single one RegisterPanel titles
          itself "Register", as v2 register-panel.tsx does. Its side sheet and print footer follow v2
          register-panel.tsx:280-317, 615-660. */}
      {register.unbound && register.registerList === 'loading' ? <View testID="register-list-loading" className="gap-2 p-2">
        <Skeleton shape="row" /><Skeleton shape="row" /><Skeleton shape="row" />
      </View> : <OpeningScroll opening={register.boundRegisterId !== null && !register.loading && !register.session}>
        <RegisterColumn register={withToasts} registerId={register.boundRegisterId}
        registers={(register.registers ?? []).map(({ id, name, currencyMismatch }) => ({ id, name, currencyMismatch }))} onPick={register.pickRegister}
        pickerUnreachable={register.registerList === 'unreachable'} onPickerRetry={register.retryRegisters}
        onOpenRegisterGuide={() => { void Linking.openURL(REGISTER_DOCS_URL); }}
        pickerSwitchHint
        configuredFloatMinor={register.configuredFloatMinor} openCard={{ keypad: true, onLastClosure: () => setPanelOpen(true), onChooseRegister: register.chooseAnotherRegister }}
        currency={currency} cartEmpty={cartEmpty} countSlot={<RegisterCount register={register} currency={currency}
          // RegisterCount draws its box and gap for any element, also one that renders nothing.
          notices={unsynced > 0 || openCarts > 0 ? <CountNotices unsynced={unsynced} openCarts={openCarts} /> : null} />}>
        {children}
        </RegisterColumn>
      </OpeningScroll>}
      <RegisterPanel register={withToasts} movementKeypad currency={currency} open={panelOpen} onOpenChange={setPanelOpen}
        registerName={register.registers?.length > 1 ? register.registerName ?? undefined : undefined}
        presentation="side" storeName={storeName} onPrintXReport={() => { setPrinted(false); setShowXReport(true); }}
        openedBy={opener ? { name: opener } : undefined} />
      {xReport && <PrintSheet testID="register-panel-print-sheet" title="X-report" printLabel="Print X-report"
        description={[xReport.registerName || 'This till', storeName].filter(Boolean).join(' · ')}
        printed={printed} onPrint={printXReport} onClose={closeXReport}>
        <ClosurePrint {...xReport} preview />
      </PrintSheet>}
      {xReport && <Portal name="x-report-print">
        <ClosurePrint {...xReport} />
      </Portal>}
      {showClosure && register.lastClosure && <>
        <ClosureSheet register={register} currency={currency} onDone={() => setShowClosure(false)} onPrint={() => {
          if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
        }} />
        {/* The browser's own print command prints this page, so a blind cashier has none. */}
        {!register.blind && <Portal name="closure-print">
          <ClosurePrint closure={register.lastClosure} storeName={storeName} currency={currency} locale={locale} />
        </Portal>}
      </>}
    </View>
  );
}
