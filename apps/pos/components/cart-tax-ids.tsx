import { useState } from 'react';
import type { JSX } from 'react';
import { View } from 'react-native';
import type { CustomerTaxId } from '@tallyui/core';
import type { useSale } from '@tallyui/pos';
import { Text } from '@tallyui/components';
import { complete, rowsOf, TaxIdRows, type Row } from './tax-id-rows';

/** A list as one text, trimmed and in capitals as the library keeps it. */
const textOf = (taxIds: CustomerTaxId[] | undefined) =>
  JSON.stringify((taxIds ?? []).map(({ type, value, country = '', label = '' }) => [type.trim(), value.trim(), country.trim().toUpperCase(), label.trim()]));

/**
 * The customer's tax ids on this sale. The rows are a draft, unlike the addresses beside them: a row without a number, or a
 * repeat of another, cannot be on a sale and must stay on the screen. Every complete row is written to the sale at once.
 */
export function CartTaxIds({ sale, country, locked: formLocked, tooOld = false }: {
  sale: ReturnType<typeof useSale>;
  /** Decides the types offered first, and the country of a new row. */
  country: string;
  /** The whole form is locked, and says why itself. */
  locked: boolean;
  /** The form is open, but the store's orders take no tax ids. */
  tooOld?: boolean;
}): JSX.Element {
  const locked = formLocked || tooOld;
  const { customer, coupons } = sale.order;
  const held = textOf(customer?.taxIds);
  const [rows, setRows] = useState(() => rowsOf(customer?.taxIds));
  // The sale's list as last drawn, and the list last written here. A sale that comes back under the open dialog gets its ids
  // after its customer: they are drawn, or the next change would drop them. The dialog can render once more with the sale of
  // before a write, and then with the write: neither may take a row that is on the screen only.
  const [seen, setSeen] = useState(held);
  const [written, setWritten] = useState<string>();
  if (held !== seen) {
    setSeen(held);
    if (held !== written) {
      setRows(rowsOf(customer?.taxIds));
      setWritten(undefined);
    }
  }
  // The sentence is read at render: `sale.error` changes one render after the refused call.
  const [refused, setRefused] = useState(false);

  function write(next: Row[]) {
    const list = complete(next);
    const accepted = sale.setTaxIds(list);
    setRefused(!accepted);
    setRows(accepted ? next : rowsOf(customer?.taxIds));
    if (accepted) setWritten(textOf(list));
  }

  const note = (testID: string, text: string) => <Text testID={testID} className="text-sm text-muted-foreground">{text}</Text>;
  return (
    <View testID="cart-tax-ids" className="gap-3">
      <Text className="text-sm font-medium text-foreground">Tax IDs</Text>
      {customer ? <>
        {tooOld ? note('cart-tax-ids-locked', 'Tax IDs on a sale need WCPOS 2.0.7 or newer on this store.') : null}
        {customer.taxIdSource === 'sale' && coupons?.some(coupon => !coupon.carried && !coupon.lines)
          ? note('cart-tax-ids-coupon', "This sale has a coupon, so the store's order won't carry the tax IDs changed here.") : null}
        {refused ? <Text testID="cart-tax-ids-error" accessibilityRole="alert" className="text-destructive">
          {sale.error || 'The tax IDs were not saved to this sale.'}</Text> : null}
        <TaxIdRows testID="cart-tax-ids" rows={rows} country={country} disabled={locked} duplicate="This tax ID is already on this sale."
          onChange={write} onAdd={setRows} />
        {locked ? null : note('cart-tax-ids-note', 'Tax IDs change on this sale only, not on the customer.')}
      </> : note('cart-tax-ids-guest', 'A tax ID needs a customer on this sale.')}
    </View>
  );
}
