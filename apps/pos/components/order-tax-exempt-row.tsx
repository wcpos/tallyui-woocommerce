import { useState, type JSX } from 'react';
import { View } from 'react-native';
import { Switch, Text } from '@tallyui/components';
import type { useSale } from '@tallyui/pos';
import { FieldLabel } from './select-chevron';

type Sale = ReturnType<typeof useSale>;

/** Takes the tax off this one sale (v2 edit-order-meta/tax-exempt-row.tsx). The library refuses a press it cannot take. */
export function OrderTaxExemptRow({ sale, canEdit }: {
  sale: Pick<Sale, 'taxExempt' | 'taxExemptAvailable' | 'setTaxExempt' | 'error'>;
  /** False: the row stays with its switch disabled, as in v2. */
  canEdit: boolean;
}): JSX.Element | null {
  const [refused, setRefused] = useState(false);
  // An exempt sale keeps the row on a store that stopped taking it, or the cashier could not switch it off.
  if (!sale.taxExemptAvailable && !sale.taxExempt) return null;
  return <View testID="order-details-tax-exempt" className="flex-row gap-3 items-start">
    <View className="w-32"><FieldLabel>Tax exempt</FieldLabel></View>
    <View className="flex-1 items-start gap-1">
      <Switch size="sm" testID="order-details-tax-exempt-switch" accessibilityLabel="Tax exempt" checked={sale.taxExempt} disabled={!canEdit}
        onCheckedChange={on => setRefused(!sale.setTaxExempt(on))} />
      <Text testID="order-details-tax-exempt-hint" className="text-sm text-muted-foreground">
        Removes all tax from this order, including fees and shipping.</Text>
      {refused ? <Text testID="order-details-tax-exempt-error" accessibilityRole="alert" className="text-destructive">
        {sale.error || 'Tax exempt was not changed on this sale.'}</Text> : null}
    </View>
  </View>;
}
