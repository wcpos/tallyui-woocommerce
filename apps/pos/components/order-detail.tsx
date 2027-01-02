import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Avatar, Button, Dialog, DialogContent, IconButton, RecordTabs, Text, XIcon, addressLines } from '@tallyui/components';
import { type CustomerAddress, type StoreOrder } from '@tallyui/core';
import { plainMoney, useFormatStoreMoney } from '../lib/money/store-money';
import { customerInitials } from '../lib/customers/customer-table';
import { orderCustomerName, storedBuyerName } from '../lib/orders/customer-name';
import { addressKey, hasAddress } from '../lib/orders/order-customer';
import { wooStatusLabel } from '../lib/orders/order-history';
import { orderIdentity, type KnownIdentity } from '../lib/orders/order-identity';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { useIsWide } from '../lib/layout/wide';
import { ListErrorBoundary } from './inline-error-boundary';
import { SheetCloseButton } from './sheet';

// v2's status tones (packages/core/src/screens/main/orders/cells/status.tsx:10-21), drawn as
// StatusBadge's dot and word (packages/components/src/status-badge/index.tsx).
type StatusTone = 'ok' | 'info' | 'warning' | 'bad' | 'muted' | 'default';
const STATUS_TONES: Record<string, StatusTone> = {
  completed: 'ok', processing: 'info', 'pos-open': 'info', 'on-hold': 'warning', pending: 'warning',
  'pos-partial': 'warning', failed: 'bad', cancelled: 'muted', refunded: 'muted', trash: 'muted',
};
// v2's tone dots on this theme's tokens: ok -> success, bad -> destructive.
const TONE_DOT: Record<StatusTone, string> = {
  ok: 'bg-success', info: 'bg-info', warning: 'bg-warning', bad: 'bg-destructive', muted: 'bg-muted-foreground', default: 'bg-primary',
};
/** v2's status dot (StatusBadge): a partial refund reads warning, as in orders/edit/view.tsx:89-100. */
export function statusDotClass(status: string, partial = false): string {
  return `h-2 w-2 shrink-0 rounded-full ${TONE_DOT[partial ? 'warning' : STATUS_TONES[status] ?? 'default']}`;
}

// v2's Payment section (orders/view/sections/payment.tsx:36-48). Settled is the store's word, a paid date or
// isPaidStatus (packages/sync-core/src/woo/moneyCommandAnswer.ts:105-123); a dead order owes nothing.
const UNPAID_STATUSES = ['pos-open', 'pos-partial', 'pending', 'failed', 'cancelled', 'refunded', 'trash'];
const DEAD_STATUSES = ['cancelled', 'failed', 'refunded', 'trash'];
/** `closing`: money is left to pay on an order that is neither settled nor dead (never told from payments of an unreadable record). `owing`: closing with nothing paid. */
export function orderPaymentState(order: StoreOrder): { paidMinor: number; remainingMinor: number; owing: boolean; closing: boolean } {
  const paidMinor = order.payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
  const remainingMinor = Math.max(0, order.totalMinor - paidMinor);
  const settled = Boolean(order.paidAt) || order.status.trim() !== '' && !UNPAID_STATUSES.includes(order.status);
  const dead = DEAD_STATUSES.includes(order.status);
  const closing = !settled && !dead && remainingMinor > 0 && !(order.payments.length > 0 && order.paymentRecordUnreadable);
  return { paidMinor, remainingMinor, owing: order.payments.length === 0 && closing, closing };
}

// v2's right side sheet (packages/components/src/dialog/index.tsx:61-78, 198-205): full height, square,
// a left hairline on the card; size xl is w-160, which apps/main/global.css:53 makes 560px.
export const ORDER_SHEET = 'fixed left-auto right-0 top-0 h-full w-full max-w-[560px] translate-x-0 translate-y-0 gap-4 rounded-none border-0 border-l border-border bg-card p-0 py-4';

// v2's TABLE_HEAD_TEXT, the caption rank (packages/components/src/table/index.tsx:105, text/ladder.ts:18).
const TABLE_HEAD_TEXT = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';

// v2's document-style section (packages/core/src/screens/main/orders/view/sections/_section.tsx).
function Section({ title, testID, last, right, children }: { title: string; testID: string; last?: boolean; right?: ReactNode; children: ReactNode }) {
  return (
    <View testID={testID} className={`px-4 py-4 ${last ? '' : 'border-b border-border'}`}>
      {right !== undefined ? (
        <View className="mb-3 flex-row items-baseline justify-between gap-2">
          <Text className="text-sm font-semibold text-foreground">{title}</Text>
          {right}
        </View>
      ) : <Text className="mb-3 text-sm font-semibold text-foreground">{title}</Text>}
      {children}
    </View>
  );
}

// v2's RefundCard (orders/view/sections/refunds.tsx).
function RefundCard({ refund, amount }: { refund: StoreOrder['refunds'][number]; amount: string }) {
  return (
    <View testID={`order-modal-refund-${refund.id}`} className="overflow-hidden rounded-md border border-border">
      <View className={`flex-row items-start justify-between gap-3 bg-destructive/5 px-3 py-2.5 ${refund.reason ? 'border-b border-border' : ''}`}>
        <Text className="min-w-0 flex-1 text-xs font-medium text-foreground tabular-nums">{`Refund #${refund.id}`}</Text>
        <Text className="text-sm font-semibold text-destructive tabular-nums">{amount}</Text>
      </View>
      {refund.reason ? <View className="px-3 py-2"><Text testID={`order-modal-refund-reason-${refund.id}`} className="text-xs italic text-foreground/80">{`“${refund.reason}”`}</Text></View> : null}
    </View>
  );
}

function Row({ testID, label, beside, amount, indent, strong, className }: {
  testID: string; label: string; beside?: ReactNode; amount: string; indent?: boolean; strong?: boolean; className?: string;
}) {
  return (
    <View testID={testID} className={`flex-row items-center justify-between py-1 ${indent ? 'pl-4' : ''} ${className ?? ''}`}>
      <View className="flex-row items-center gap-2">
        <Text className={strong ? 'font-semibold text-foreground' : 'text-muted-foreground'}>{label}</Text>
        {beside}
      </View>
      <Text className={strong ? 'font-semibold text-foreground' : 'text-foreground'}>{amount}</Text>
    </View>
  );
}

function AddressBlock({ testID, title, address }: { testID: string; title: string; address: CustomerAddress }) {
  return (
    <View testID={testID}>
      <Text className="mb-1 text-xs font-medium text-muted-foreground">{title}</Text>
      {addressLines(address, { showName: true }).map((line, index) => <Text key={index} className="text-sm text-foreground">{line}</Text>)}
    </View>
  );
}

function Chip({ text }: { text: string }) {
  return (
    <View className="self-start rounded bg-primary/10 px-1.5 py-0.5">
      <Text className="text-xs font-medium tabular-nums text-primary">{text}</Text>
    </View>
  );
}

/** v2's order modal for a store order, with View, optional Edit and JSON tabs. */
export function OrderDetailView({ order, onReceipt, onClose, onSync, syncing, saving, known = {}, edit, payments }: {
  order: StoreOrder; onReceipt(): void; onClose(): void; onSync?(): void; syncing?: boolean; saving?: boolean; known?: KnownIdentity;
  edit?: ReactNode;
  /** Draws the payment rows; without it they stand as they are. */
  payments?: (rows: ReactNode) => ReactNode;
}) {
  const formatMoney = useFormatStoreMoney();
  const zone = useStoreZone();
  const wide = useIsWide();
  const close = <SheetCloseButton testID="dialog-footer-close" className={wide ? undefined : 'w-full'} onPress={onClose} />;
  const receipt = <Button testID="order-modal-receipt" variant="outline" disabled={saving} className={wide ? 'h-11 border-border' : 'h-11 w-full border-border'} onPress={onReceipt}><Text>Receipt</Text></Button>;
  // v2 view.tsx:156-162: Sync is the footer's `record` slot, outline (dialog/index.tsx:376); v2 draws no busy state, this disables it.
  const sync = onSync && <Button testID="order-modal-sync" variant="outline" disabled={syncing || saving} className={wide ? 'h-11 border-border' : 'h-11 w-full border-border'} onPress={onSync}><Text>Sync</Text></Button>;
  const gross = (net: number, tax: number) => order.pricesIncludeTax ? net + tax : net;
  const money = (amount: number) => formatMoney({ amount, currency: order.currency }) ?? plainMoney({ amount, currency: order.currency });
  const refunded = order.refunds.reduce((sum, refund) => sum + refund.amountMinor, 0);
  const partial = refunded > 0 && refunded < order.totalMinor;
  const statusLabel = partial ? 'Partially refunded' : wooStatusLabel(order.status);
  const payment = orderPaymentState(order);
  const paymentRows = order.payments.map(({ title, method, amountMinor }, index) => (
    <Row key={`payment-${index}`} testID="order-modal-payment" label={title ?? method} amount={money(amountMinor)} />
  ));
  const buyerName = storedBuyerName(order.customer);
  const { billingAddress: billing, shippingAddress: shipTo } = order;
  const phone = billing?.phone?.trim();
  const note = order.customerNote?.trim();
  const showBilling = hasAddress(billing);
  const showShipping = hasAddress(shipTo) && addressKey(shipTo) !== addressKey(billing);

  const rowCount = order.lines.length + order.fees.length;
  const rowClass = (index: number) => `flex-row items-center gap-3 py-2.5 ${index < rowCount - 1 ? 'border-b border-border' : ''}`;
  const subtotal = order.lines.reduce((sum, line) => sum + gross(line.subtotalMinor, line.subtotalTaxMinor), 0);
  const discount = gross(order.discountMinor, order.discountTaxMinor);
  const shipping = order.shipping.reduce((sum, charge) => sum + gross(charge.totalMinor, charge.taxMinor), 0);
  const fees = order.fees.reduce((sum, fee) => sum + gross(fee.totalMinor, fee.taxMinor), 0);

  return (
    <View className="min-h-0 flex-1 gap-4">
      <View className="flex-row items-center justify-between gap-2 pl-4 pr-1">
        {/* v2's dialog rank (text/ladder.ts l.10 `dialog: 'text-lg font-strong'`), 16 px, with the title's leading-none. */}
        <Text testID="order-modal-title" accessibilityRole="header" className="flex-1 text-lg font-semibold leading-none text-foreground">
          {`Order #${order.reference}`}
        </Text>
        <IconButton testID="order-modal-close" accessibilityLabel="Close" variant="ghost" size="md" onPress={onClose}><XIcon size={18} /></IconButton>
      </View>
      <RecordTabs testID="order-modal-tabs" json={order}
        copyText={typeof navigator !== 'undefined' && navigator.clipboard?.writeText
          ? text => navigator.clipboard.writeText(text) : undefined}
        tabs={[{ value: 'view', label: 'View', content: (
      <ScrollView testID="order-modal-view" className="flex-1">
        <View className="gap-2 border-b border-border p-4">
          <View testID="order-modal-status" className="flex-row items-center gap-1.5 self-start">
            <View aria-hidden className={statusDotClass(order.status, partial)} />
            <Text className="shrink text-sm text-foreground">{statusLabel}</Text>
          </View>
          {/* v2's OrderIdentity (orders/edit/view.tsx:33-70) at the key rank (text/ladder.ts:14). */}
          <Text testID="order-modal-identity" className="text-sm text-muted-foreground">{orderIdentity(order, known, new Date(), zone)}</Text>
        </View>

        <Section title="Items" testID="order-modal-items">
          {rowCount === 0
            ? <Text className="text-muted-foreground">No line items.</Text>
            : <>
                <View className="flex-row gap-3 border-b border-border pb-2">
                  <View className="w-8"><Text testID="order-modal-head-qty" className={TABLE_HEAD_TEXT}>Qty</Text></View>
                  <View className="min-w-0 flex-1"><Text testID="order-modal-head-item" className={TABLE_HEAD_TEXT}>Item</Text></View>
                  {/* v2 line-items.tsx:99,173: a phone drops the Price column, as the cart does; the unit moves into the sub-line. */}
                  {wide ? <View className="w-20 items-end"><Text testID="order-modal-head-price" className={TABLE_HEAD_TEXT}>Price</Text></View> : null}
                  <View className="w-20 items-end"><Text testID="order-modal-head-total" className={TABLE_HEAD_TEXT}>Total</Text></View>
                </View>
                {order.lines.map((line, index) => {
                  const lineSubtotal = gross(line.subtotalMinor, line.subtotalTaxMinor);
                  const total = gross(line.totalMinor, line.taxMinor);
                  const discounted = Math.abs(lineSubtotal) > Math.abs(total);
                  // `|| 0`: a free returned line divides to -0, which would read -$0.00.
                  const originalUnit = line.quantity !== 0 ? Math.round(lineSubtotal / line.quantity) || 0 : 0;
                  const unit = line.quantity !== 0 ? Math.round((discounted ? total : lineSubtotal) / line.quantity) || 0 : 0;
                  return (
                    <View key={line.id} testID={`order-modal-line-${index}`} className={rowClass(index)}>
                      <View className="w-8"><Text>{line.quantity}</Text></View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text className="font-medium text-foreground">{line.name || '—'}</Text>
                        {line.sku || !wide ? (
                          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
                            {line.sku ? <Chip text={line.sku} /> : null}
                            {/* v2 line-items.tsx:84-95: a phone's sub-line carries the unit, then the struck original when discounted. */}
                            {wide ? null : (
                              <Text testID={`order-modal-line-${index}-unit`} className="text-xs tabular-nums text-muted-foreground">
                                {discounted ? `${money(unit)} · ` : ''}
                                {discounted
                                  ? <Text testID={`order-modal-line-${index}-was`} className="text-xs tabular-nums text-muted-foreground/70 line-through">{money(originalUnit)}</Text>
                                  : money(unit)}
                              </Text>
                            )}
                          </View>
                        ) : null}
                      </View>
                      {wide ? (
                        <View testID={`order-modal-line-${index}-price`} className="w-20 items-end">
                          {discounted && (
                            <Text testID={`order-modal-line-${index}-was`} className="text-xs text-muted-foreground line-through">{money(originalUnit)}</Text>
                          )}
                          <Text>{money(unit)}</Text>
                        </View>
                      ) : null}
                      <View className="w-20 items-end"><Text className="font-medium text-foreground">{money(total)}</Text></View>
                    </View>
                  );
                })}
                {order.fees.map((fee, index) => (
                  <View key={`fee-${index}`} testID={`order-modal-fee-${index}`} className={rowClass(order.lines.length + index)}>
                    {/* v2 line-items.tsx:140-141 draws the fee's "+" tile beside the 28 px line images; with no line image
                        here, a phone puts it in the empty Qty cell so the names stay in line. */}
                    <View className="w-8">
                      {wide ? null : (
                        <View testID={`order-modal-fee-${index}-tile`} className="h-7 w-7 items-center justify-center rounded bg-primary/10">
                          <Text className="text-base font-semibold text-primary">+</Text>
                        </View>
                      )}
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="font-medium text-foreground">{fee.name || 'Fees'}</Text>
                      <Text className="text-xs text-muted-foreground">Fees</Text>
                    </View>
                    {/* v2 line-items.tsx:153: the fee's Price spacer goes with the column. */}
                    {wide ? <View testID={`order-modal-fee-${index}-price`} className="w-20" /> : null}
                    <View className="w-20 items-end">
                      <Text className="font-medium text-foreground">{money(gross(fee.totalMinor, fee.taxMinor))}</Text>
                    </View>
                  </View>
                ))}
              </>}
        </Section>

        <Section title="Totals" testID="order-modal-totals">
          <Row testID="order-modal-total-subtotal" label="Subtotal" amount={money(subtotal)} />
          {discount > 0 && (
            <Row testID="order-modal-total-discount" label="Discount" amount={`-${money(discount)}`}
              beside={order.coupons.length > 0 ? <Chip text={order.coupons.map(coupon => coupon.code).join(', ')} /> : undefined} />
          )}
          {order.shipping.length > 0 && (
            <Row testID="order-modal-total-shipping" label="Shipping" amount={money(shipping)}
              beside={<Text className="text-xs text-muted-foreground">{`· ${order.shipping[0].name}`}</Text>} />
          )}
          {fees > 0 && <Row testID="order-modal-total-fees" label="Fees" amount={money(fees)} />}
          {(order.taxMinor > 0 || order.taxLines.length > 0) && (
            <Row testID="order-modal-total-tax" label="Tax" amount={money(order.taxMinor)} />
          )}
          {order.taxLines.map((line, index) => (
            <Row key={`tax-${index}`} testID={`order-modal-total-tax-${index}`} indent amount={money(line.amountMinor)}
              label={line.label ? `${line.label} ${line.ratePpm / 10000}%` : `Tax ${index + 1}`} />
          ))}
          {refunded > 0 && <Row testID="order-modal-total-refund" label="Refund" amount={`-${money(refunded)}`} />}
          <Row testID="order-modal-total-total" strong className="mt-1 border-t border-border pt-2"
            label={refunded > 0 ? 'Net Payment' : 'Total'} amount={money(order.totalMinor - refunded)} />
        </Section>

        {(order.payments.length > 0 || payment.owing || refunded > 0) && (
          <Section title={order.payments.length > 1 ? 'Payments' : 'Payment'} testID="order-modal-payments">
            {payments ? payments(paymentRows) : paymentRows}
            {payment.closing && (
              <>
                {payment.owing && <Text testID="order-modal-no-payments" className="text-sm text-muted-foreground">No payments yet</Text>}
                <View testID="order-modal-ledger" className="pt-2">
                  <Row testID="order-modal-ledger-total" label="Total" amount={money(order.totalMinor)} />
                  <Row testID="order-modal-ledger-paid" label="Paid" amount={money(payment.paidMinor)} />
                  <Row testID="order-modal-ledger-remaining" strong className="mt-1 border-t border-border pt-2" label="Remaining" amount={money(payment.remainingMinor)} />
                </View>
              </>
            )}
            {refunded > 0 && <Row testID="order-modal-payment-refund" className="mt-2" label="Refund" amount={`-${money(refunded)}`} />}
          </Section>
        )}

        {order.refunds.length > 0 && (
          <Section title="Refunds" testID="order-modal-refunds"
            right={<Text testID="order-modal-refunds-summary" className="text-xs text-muted-foreground tabular-nums">
              {`${order.refunds.length} ${order.refunds.length === 1 ? 'refund' : 'refunds'} · -${money(refunded)}`}</Text>}>
            <View className="gap-2">
              {order.refunds.map((refund, index) => (
                <RefundCard key={refund.id || String(index)} refund={refund} amount={`-${money(refund.amountMinor)}`} />
              ))}
            </View>
          </Section>
        )}

        <Section title="Customer" testID="order-modal-customer" last>
          {/* v2 orders/view/sections/customer.tsx:78-93 and user-avatar/customer-avatar.tsx CustomerAvatar. */}
          <View className="flex-row items-center gap-2">
            {/* v2's Guest glyph (icon="customer") waits on an Avatar icon slot in @tallyui/components. */}
            <Avatar testID="order-modal-customer-avatar" size="md" tone={order.customer?.id || buyerName ? 'primary' : 'muted'}
              fallback={order.customer?.id || buyerName ? customerInitials({ name: buyerName || order.customer?.email || '', email: order.customer?.email }) : ''} />
            <View className="min-w-0 flex-1">
              <Text className="font-medium text-foreground" numberOfLines={1}>{orderCustomerName(order.customer)}</Text>
              {order.customer?.email ? <Text className="text-xs text-muted-foreground" numberOfLines={1}>{order.customer.email}</Text> : null}
            </View>
          </View>
          {phone ? <Text testID="order-modal-customer-phone" className="mt-2 text-xs text-muted-foreground">{phone}</Text> : null}
          {note ? (
            <View testID="order-modal-customer-note" className="mt-3 rounded-r-md border border-l-4 border-border border-l-primary bg-primary/5 px-3 py-2.5">
              <Text className="text-xs font-semibold text-foreground">Customer note</Text>
              <Text className="mt-0.5 text-xs text-foreground">{note}</Text>
            </View>
          ) : null}
          {showBilling || showShipping ? (
            <View testID="order-modal-addresses" className="mt-3 gap-3">
              {showBilling ? <AddressBlock testID="order-modal-billing" title="Billing address" address={billing} /> : null}
              {showShipping ? <AddressBlock testID="order-modal-shipping" title="Shipping address" address={shipTo} /> : null}
            </View>
          ) : null}
        </Section>
      </ScrollView>
        ) }, ...(edit != null ? [{ value: 'edit', label: 'Edit', content: edit }] : [])]} />
      {/* v2 dialog/index.tsx:343,381-411: `secondary` is the `other` slot; a phone stacks it above the dismiss, all w-full.
          The `record` slot (Sync) leads a wide footer apart from the rest, and a phone puts it under the dismiss. */}
      <View testID="order-modal-footer" className={wide ? `flex-row flex-wrap items-center ${sync ? 'justify-between' : 'justify-end'} gap-2 border-t border-border px-4 pt-4` : 'flex-col gap-2 border-t border-border px-4 pt-4'}>
        {wide
          ? sync ? <>{sync}<View className="min-w-0 shrink flex-row flex-wrap gap-2">{close}{receipt}</View></> : <>{close}{receipt}</>
          : <>{receipt}{close}{sync}</>}
      </View>
    </View>
  );
}

/** v2's order record dialog (orders/edit/modal.tsx, record-dialog/index.tsx) in a right side sheet. */
export function OrderDetailSheet({ order, onClose, ...view }: Parameters<typeof OrderDetailView>[0]) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent testID="order-modal" accessibilityLabel={`Order #${order.reference}`} className={ORDER_SHEET}>
        <ListErrorBoundary resetKey={order.id} onDismiss={onClose}>
        <OrderDetailView order={order} onClose={onClose} {...view} />
        </ListErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}
