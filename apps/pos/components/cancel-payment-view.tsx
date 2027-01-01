import type { JSX } from 'react';
import { View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import type { PaymentMethodDescriptor } from '@tallyui/core';
import { plainMoney, useFormatStoreMoney } from '../lib/money/store-money';
import { paymentTitle } from '../lib/sale/use-split-tender';

export interface CancelPaymentViewProps {
  payments: ReadonlyArray<{ id: string; method: string; methodId?: string; amountMinor: number }>;
  methods?: readonly PaymentMethodDescriptor[];
  currency: string;
  /** `finishedOrderMarks` of the sale; without it every payment is to give back. */
  marks?: ReadonlyMap<string, 'held' | 'check'>;
  onKeep: () => void;
  onConfirm: () => void;
}

// Cancelling mid-split is a physical act first: cash taken has to go back out of the drawer (v2 CancelPaymentView).
export function CancelPaymentView(props: CancelPaymentViewProps): JSX.Element {
  const formatMoney = useFormatStoreMoney();
  const { payments, methods = [], currency, marks, onKeep, onConfirm } = props;
  const allHeld = payments.every(payment => marks?.get(payment.id) === 'held');
  return (
    <View testID="cancel-payment" className="gap-4 p-4" dataSet={{ print: 'hide' }}>
      <Text className="text-lg font-semibold">{allHeld ? 'Clear this sale?' : 'Cancel this payment?'}</Text>
      {payments.some(payment => !marks?.has(payment.id))
        ? <Text className="text-sm text-muted-foreground">Money already taken has to go back to the customer:</Text> : null}
      {payments.map(payment => {
        const money = formatMoney({ amount: payment.amountMinor, currency }) ?? plainMoney({ amount: payment.amountMinor, currency });
        const label = paymentTitle(methods, payment);
        const mark = marks?.get(payment.id);
        return <Text key={payment.id} testID={`checkout-cancel-leg-${payment.id}`} className="rounded-md border border-border p-2 text-sm">
          {mark === 'held' ? `${money} is in the finished order. Do not give it back.`
            : mark === 'check' ? `${money} ${label}. Check the finished order before giving this back.`
            : payment.method === 'cash' ? `Return ${money} cash to the customer` : `Void ${money} on ${label}`}
        </Text>;
      })}
      <View className="flex-row justify-end gap-2">
        <Button variant="outline" testID="checkout-cancel-keep-going" onPress={onKeep}><Text>{allHeld ? 'Go back' : 'Keep taking payment'}</Text></Button>
        <Button variant="destructive" testID="checkout-cancel-confirm" onPress={onConfirm}><Text>{allHeld ? 'Clear this sale' : 'Cancel payments'}</Text></Button>
      </View>
    </View>
  );
}
