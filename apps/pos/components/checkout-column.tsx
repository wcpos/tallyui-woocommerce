import { useMemo, useState, type JSX } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import { legStatus, type useSale } from '@tallyui/pos';
import type { useOfflineLegs } from '../lib/sale/offline-legs';
import { APP_PAYMENT_METHODS } from '../lib/sale/till-payment-methods';
import type { SplitTender } from '../lib/sale/use-split-tender';
import type { useStorageStop } from '../lib/storage-health';
import type { ScanEnds } from '../lib/scan/use-scan-clears-amount';
import { finishedOrderMarks, type useTenderCancel } from '../lib/sale/use-tender-cancel';
import { CancelPaymentView } from './cancel-payment-view';
import { CheckoutTitleBar } from './checkout-title-bar';
import { LedgerPane } from './ledger-pane';
import { SplitTenderPane } from './split-tender-pane';
import { StorageOutageBanner } from './storage-outage-banner';
import { heldMinor, TenderPane, useElapsed, type useSingleSave } from './tender-pane';

/** The library gives up on a write after 60 s, but a read before the write can hang for good: past this the notice is drawn again. */
const SAVE_HIDES_NOTICE_MS = 65_000;

/** Close and Escape: a tender with a held payment asks first; an untaken Card preset goes, so only held payments are listed and voided. */
export function leaveCheckout(sale: ReturnType<typeof useSale>, multi: boolean, requestCancel: () => void): void {
  if (sale.saving) return;
  if (multi) return requestCancel();
  if (heldMinor(sale) === 0) return sale.cancelTender();
  sale.setTender(null);
  requestCancel();
}

/** In place of the tender when the till has no payment method to show. */
function MethodsProblem({ problem, reading, retry }: { problem: 'unread' | 'none'; reading: boolean; retry: () => void }): JSX.Element {
  return <View className="gap-2 p-4">
    <Text testID="tender-methods-problem" accessibilityRole="alert" className="text-center">
      {problem === 'unread' ? 'The payment methods could not be read from the store.'
        : "This store has no payment method the till can use. Switch one on in the store's POS settings."}
    </Text>
    <Button variant="outline" testID="tender-methods-retry" disabled={reading} onPress={retry}><Text>Try again</Text></Button>
  </View>;
}

/**
 * WCPOS v2's checkout column (checkout-column.tsx): the title bar and the tender. Wide, it fills the products column and
 * the ledger is the cart column's; on the phone layout (below 900 × 480) it fills the cart pane with the app's ledger under the tender.
 * Down to the payment pane the tree is the same for both, so a width change does not draw the pane anew (#907).
 */
export function CheckoutColumn({ sale, outbox, multi, wide, cancel, offlineLegs, singleSave, scanEnds, singleMethods, tender, methodsReady, problem, reading, retry, stockStop, storage }: {
  sale: ReturnType<typeof useSale>; outbox: boolean; multi: boolean; wide: boolean;
  cancel: ReturnType<typeof useTenderCancel> & { voiding: () => boolean }; offlineLegs: ReturnType<typeof useOfflineLegs>;
  singleSave: ReturnType<typeof useSingleSave>;
  /** The till's scan detector, for the single pane. */
  scanEnds: ScanEnds;
  /** The single path's descriptors (`useSinglePaymentMethods`): empty when the store has none switched on that it can take. */
  singleMethods: readonly PaymentMethodDescriptor[];
  /** The split path's tender, held by the till, and whether a connector has answered for its methods (ADR-094 D5). */
  tender: SplitTender; methodsReady: boolean;
  problem: 'unread' | 'none' | undefined; reading: boolean; retry: () => void;
  /** Why the stock refuses a payment now (`stockStopText`). */
  stockStop?: string;
  /** The local database's stop: its notice stands above the pane, and the pane asks it at every press that takes or completes. */
  storage?: ReturnType<typeof useStorageStop>;
}): JSX.Element {
  const { cancelling, voidError, requestCancel, keepPayments, confirmCancel, removeLeg, voiding } = cancel;
  const live = sale.order.payments.filter(p => legStatus(p) !== 'voided');
  // A sale paid in full or free takes nothing more, so it can be completed when the store has no method switched on: Cash only opens the pane.
  const held = heldMinor(sale);
  const free = sale.order.totalMinor === 0;
  const tiles = singleMethods.length === 0 && (held > 0 || free) && held >= sale.order.totalMinor ? [APP_PAYMENT_METHODS[0]] : singleMethods;
  // A sale paid in full or free needs no method of the store, so its split pane neither waits for the list nor asks for one.
  const splitReady = methodsReady || free || (held > 0 && held >= sale.order.totalMinor);
  // Both our TenderPane and the library's TenderPane already show sale.error.
  const paneShowsError = !(cancelling && live.length > 0) && (multi ? splitReady : tiles.length > 0);
  const error = voidError || (paneShowsError ? null : sale.error);
  const voidLine = error ? <Text testID="tender-void-error" accessibilityRole="alert" className="text-destructive">{error}</Text> : null;
  // The split pane's saves in flight. `sale.error` cannot tell: a retry does not clear it, and an old one can stand while a first save runs.
  const [saves, setSaves] = useState(0);
  const splitSale = useMemo(() => ({ ...sale, complete: () => {
    setSaves(count => count + 1);
    return sale.complete().finally(() => setSaves(count => count - 1));
  } }), [sale]);
  // Not while the sale is being saved: a stopped write can still go through, and "Reload the app" then could lose a sale whose cash is taken.
  const savingNow = singleSave.completing || saves > 0 || (sale.saving && !sale.error);
  const saveOverdue = useElapsed(savingNow, SAVE_HIDES_NOTICE_MS);
  const storageLine = storage?.degraded && (!savingNow || saveOverdue) ? <View testID="checkout-storage-unavailable"><StorageOutageBanner degraded /></View> : null;
  const offline = live.filter(payment => offlineLegs.ids.has(payment.id)).length;
  return outbox ? (
    // v2's tender pane is a ScrollView (checkout/tender/tender-pane.tsx:377) whose content takes a minimum height, never
    // a height (checkout/LEDGER.md:49), so on a phone a tall pane scrolls to the commit button.
    <ScrollView testID="checkout-scroll" className="flex-1" contentContainerClassName="grow" keyboardShouldPersistTaps="handled">
      {cancelling && live.length > 0 ? <>
        {voidLine}
        <CancelPaymentView payments={live} methods={multi ? tender.methods : singleMethods} currency={sale.order.currency}
          marks={finishedOrderMarks(sale)} onKeep={keepPayments} onConfirm={confirmCancel} />
      </> : !multi ? <>
        <CheckoutTitleBar disabled={sale.saving} onClose={() => leaveCheckout(sale, multi, requestCancel)} />
        {voidLine}
        {storageLine}
        {tiles.length > 0 ? <TenderPane sale={sale} methods={tiles} voiding={voiding} singleSave={singleSave} scanEnds={scanEnds} stockStop={stockStop} storageRefuses={storage?.refuses} />
          : <MethodsProblem problem="none" reading={reading} retry={retry} />}
      </> : <>
        <CheckoutTitleBar disabled={sale.saving} onClose={requestCancel}>
          {/* v2's CancelPaymentButton (checkout-body-view.tsx:87-101): outline-destructive (button/index.tsx:53-54), sm beside
              the title when wide, default in the phone sheet (tender-checkout.tsx:129), disabled while the order saves. */}
          {live.length > 0 ? <Button variant="outline" className="border-destructive bg-card" size={wide ? 'sm' : undefined} disabled={sale.saving} testID="checkout-cancel-payment" onPress={requestCancel}><Text>Cancel payment</Text></Button> : null}
        </CheckoutTitleBar>
        {voidLine}
        {storageLine}
        {/* A free sale's pane needs no started tender: it takes no money, only Complete sale. */}
        {splitReady ? <SplitTenderPane sale={splitSale} tender={tender} picker={wide ? undefined : tender.picker} onRecordedOffline={offlineLegs.mark} voiding={voiding} stockStop={stockStop} storageRefuses={storage?.refuses} />
          : problem ? <MethodsProblem problem={problem} reading={reading} retry={retry} />
          : <Text testID="tender-methods-loading" className="p-4 text-center text-muted-foreground">Loading payment methods…</Text>}
        {/* Wide, the legs are in the cart column's ledger; under the tender only their offline count stays. */}
        {!wide ? <LedgerPane order={sale.order} methods={tender.methods} recordedOffline={offlineLegs.ids} onRemove={sale.saving ? undefined : id => { void removeLeg(id); }} />
          : offline > 0 ? <Text testID="checkout-offline-legs" className="px-2 text-sm text-muted-foreground">{`${offline} ${offline === 1 ? 'payment' : 'payments'} recorded offline`}</Text> : null}
      </>}
    </ScrollView>
  ) : <>
    <Text>Taking payment arrives in the next update</Text>
    <Button onPress={() => sale.cancelTender()}><Text>Back to cart</Text></Button>
  </>;
}
