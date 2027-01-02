import type { JSX, ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Badge, CartTotal, PickStepper, Text, useT, type TenderPicker } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import { buildReceiptData, countsTowardPaid, displayLineOriginalMinor, displayLineTotalMinor, heldUnitsByLine, isInMotion } from '@tallyui/pos';
import type { useSale } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { paymentTitle } from '../lib/sale/use-split-tender';

type Order = ReturnType<typeof useSale>['order'];

/** The library Cart's rule: units of a line that this payment can still pick; 0 for none. */
export function pickableUnits(picker: TenderPicker | undefined, line: { id: string; quantity: number }, amountMinor: number): number {
  if (!picker || !Number.isInteger(line.quantity) || line.quantity <= 0 || amountMinor < 0) return 0;
  return Math.max(0, line.quantity - (picker.paid[line.id] ?? 0));
}

/** v2's `1 of 2 paid · Card`; undefined while no payment that counts, or is in motion, is for units of the line. */
export function paidUnitsText(order: Order, methods: readonly PaymentMethodDescriptor[], line: { id: string; quantity: number }): string | undefined {
  const legs = order.payments.filter(leg => leg.units?.[line.id] && (countsTowardPaid(leg) || isInMotion(leg)));
  if (legs.length === 0) return undefined;
  const titles = new Set(legs.map(leg => paymentTitle(methods, leg)));
  return `${heldUnitsByLine(legs)[line.id]} of ${line.quantity} paid · ${[...titles].join(' + ')}`;
}

/** The paid units of a line, in the style of the ledger's "ok" mark (`TONE` in ledger-pane.tsx). */
export function PaidMark({ lineId, children }: { lineId: string; children: string }): JSX.Element {
  return <Badge testID={`checkout-order-line-${lineId}-paid`} variant="success" className="min-h-6 min-w-6 justify-center self-start px-2 py-0.5 bg-success/15">
    <Text className="text-sm font-bold tabular-nums text-foreground">{children}</Text>
  </Badge>;
}

/** A line's total after its discounts, as the library's cart draws it (cart-line.tsx): the amount before stands above, struck through. */
export function LineAmounts({ order, lineId, money }: { order: Order; lineId: string; money: (amount: number) => string }): JSX.Element {
  const originalMinor = displayLineOriginalMinor(order, lineId);
  const original = originalMinor === undefined ? undefined : money(originalMinor);
  return <View>
    {original === undefined ? null : <Text testID={`checkout-order-line-${lineId}-original`} accessibilityLabel={`Before discount ${original}`}
      style={{ textDecorationLine: 'line-through' }} numberOfLines={1}
      className="text-right text-base leading-tight tabular-nums text-muted-foreground line-through">{original}</Text>}
    <Text className="text-right font-semibold tabular-nums text-foreground">{money(displayLineTotalMinor(order, lineId))}</Text>
  </View>;
}

/** A line's name. While units can be picked, a press picks all of them. */
export function PickName({ line, units, picker }: { line: { id: string; name: string }; units: number; picker: TenderPicker | undefined }): JSX.Element {
  const name = <Text className="text-foreground" numberOfLines={2}>{line.name}</Text>;
  return picker && units > 0 ? <Pressable testID={`checkout-order-line-${line.id}-pick`} accessibilityRole="button"
    onPress={() => picker.onPick(line.id, units)} className="min-h-11 justify-center self-stretch">{name}</Pressable> : name;
}

/**
 * Like v2's stilled cart (stilled-cart.tsx), the order beside the tender shows product lines, charges and totals.
 * The Total itself is in the ledger below. Only product lines can be picked. With a picker
 * (Split open) each line picks the units this payment is for, on a row of its own: beside the total and the stepper a
 * narrow column has no width left for the name.
 */
export function CheckoutOrderLines({ order, picker, methods, taxLabel, taxDisplay = 'itemized', coupons, couponDiscountMinor }: {
  order: Order; picker?: TenderPicker; methods: readonly PaymentMethodDescriptor[];
  taxLabel?: (ratePpm: number, rate: { code?: string; ratePpm: number }) => string;
  taxDisplay?: 'itemized' | 'single'; coupons?: ReactNode; couponDiscountMinor?: number;
}): JSX.Element {
  const t = useT();
  const rowLabel = taxLabel ?? ((ratePpm: number) => t('pos_cart.tax_rate_label', { rate: ratePpm / 10000 }));
  const formatMoney = useFormatStoreMoney();
  const money = (amount: number) => ({ amount, currency: order.currency });
  const formatted = (amount: number) => formatMoney(money(amount)) ?? '';
  const { totals, fees, shipping } = buildReceiptData(order, { storeName: '' });
  const taxRows = order.taxExempt === true ? [{ label: t('common.tax_exempt'), amount: money(0) }] : taxDisplay === 'single'
    ? totals.taxMinor !== 0 ? [{ label: t('common.total_tax'), amount: money(totals.taxMinor) }] : []
    : totals.taxLines.map((line) => ({ label: rowLabel(line.ratePpm, { code: line.code, ratePpm: line.ratePpm }), amount: money(line.amountMinor) }));
  return <ScrollView testID="checkout-order-lines" className="min-h-40 flex-1">
    {order.lineItems.map((line, index) => {
      const units = pickableUnits(picker, line, order.display.lines.find(entry => entry.lineId === line.id)?.amountMinor ?? 0);
      const picked = units > 0 && (picker?.picked[line.id] ?? 0) > 0;
      const paid = paidUnitsText(order, methods, line);
      return <View key={line.id} testID={`checkout-order-line-${line.id}`}
        className={`px-2 py-2${index > 0 ? ' border-t border-border' : ''}${picked ? ' bg-muted' : ''}`}>
        <View className="flex-row items-center gap-2">
          {units > 0 || paid ? <View className="min-w-0 flex-1 gap-1">
            <PickName line={line} units={units} picker={picker} />
            {picker && picked ? <Text className="text-sm tabular-nums text-muted-foreground">{`${formatted(picker.unitMinor(line.id, 1))} each`}</Text> : null}
            {paid ? <PaidMark lineId={line.id}>{paid}</PaidMark> : null}
          </View> : <Text className="flex-1 text-foreground" numberOfLines={2}>{line.name}</Text>}
          {units === 0 && line.quantity !== 1 ? <Text className="tabular-nums text-muted-foreground">{`× ${line.quantity}`}</Text> : null}
          <LineAmounts order={order} lineId={line.id} money={formatted} />
        </View>
        {picker && units > 0 ? <View className="flex-row justify-end">
          <PickStepper picker={picker} id={line.id} name={line.name} unpaid={units} currency={order.currency} />
        </View> : null}
      </View>;
    })}
    {([['fee', order.display.fees], ['shipping', order.display.shipping]] as const).map(([kind, rows]) =>
      rows?.map((row, index) => <View key={row.id} testID={`checkout-order-charge-${kind}-${index}`}
        className="flex-row items-center gap-2 border-t border-border px-2 py-2">
        <Text className="flex-1 text-foreground" numberOfLines={2}>{row.name}</Text>
        <Text className="text-right font-semibold tabular-nums text-foreground">{formatted(row.amountMinor)}</Text>
      </View>))}
    <View testID="checkout-order-totals" className="border-t border-border">
      <CartTotal subtotal={money(totals.subtotalMinor)} total={money(totals.totalMinor)}
        discount={money(couponDiscountMinor === undefined ? totals.discountMinor : Math.max(0, totals.discountMinor - couponDiscountMinor))}
        fees={money(fees.reduce((sum, row) => sum + row.amountMinor, 0))}
        shipping={money(shipping.reduce((sum, row) => sum + row.amountMinor, 0))}
        taxLines={taxRows} taxInclusive={order.taxExempt === true ? undefined : totals.taxInclusive} afterSubtotal={coupons} showTotal={false} />
    </View>
  </ScrollView>;
}
