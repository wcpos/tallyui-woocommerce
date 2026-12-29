import { useEffect, type JSX } from 'react';
import { View } from 'react-native';
import { PickStepper, Text, type TenderPicker } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import type { useSale } from '@tallyui/pos';
import { useFormatStoreMoney } from '../lib/money/store-money';
import { PaidMark, paidUnitsText, pickableUnits, PickName } from './checkout-order-lines';

/** The phone's picker, in the keypad's place: v2's pick list (checkout/tender/tender-pane.tsx), by the rules of `CheckoutOrderLines`. */
export function CheckoutPickList({ picker, order, methods, onShown }: {
  picker: TenderPicker; order: ReturnType<typeof useSale>['order']; methods: readonly PaymentMethodDescriptor[];
  /** True while the list is on screen. Must be stable. */
  onShown: (shown: boolean) => void;
}): JSX.Element {
  const formatMoney = useFormatStoreMoney();
  const money = (amount: number) => formatMoney({ amount, currency: order.currency }) ?? '';
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return <View>
    {order.lineItems.map((line, index) => {
      const totalMinor = order.display.lines.find(entry => entry.lineId === line.id)?.amountMinor ?? 0;
      const units = pickableUnits(picker, line, totalMinor);
      const picked = units > 0 && (picker.picked[line.id] ?? 0) > 0;
      const paid = paidUnitsText(order, methods, line);
      return <View key={line.id} testID={`checkout-order-line-${line.id}`}
        className={`flex-row items-center gap-2 px-2 py-2${index > 0 ? ' border-t border-border' : ''}${picked ? ' bg-muted' : ''}`}>
        <View className="min-w-0 flex-1 gap-1">
          <PickName line={line} units={units} picker={picker} />
          {paid ? <PaidMark lineId={line.id}>{paid}</PaidMark>
            : units > 0 ? <Text className="text-sm tabular-nums text-muted-foreground">{`${money(picker.unitMinor(line.id, 1))} each`}</Text> : null}
        </View>
        {units > 0 ? <PickStepper picker={picker} id={line.id} name={line.name} unpaid={units} currency={order.currency} /> : <>
          <Text className="tabular-nums text-muted-foreground">{`× ${line.quantity}`}</Text>
          <Text className="text-right font-semibold tabular-nums text-foreground">{money(totalMinor)}</Text>
        </>}
      </View>;
    })}
  </View>;
}
