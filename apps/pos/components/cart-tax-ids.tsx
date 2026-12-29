import { useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { View } from 'react-native';
import { ORDER_TAX_ID_VALUE_MAX, ORDER_TAX_IDS_MAX, type CustomerTaxId } from '@tallyui/core';
import type { useSale } from '@tallyui/pos';
import { Button, Input, Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue, Text } from '@tallyui/components';
import { matchesTaxIdFormat, suggestedTaxIdTypes, TAX_ID_TYPES, taxIdType } from '../lib/customers/tax-id-types';
import { ChevronDownIcon, SELECT_FACE } from './select-chevron';

interface Row { key: number; type: string; value: string; country: string; label?: string }

const rowsOf = (taxIds: CustomerTaxId[] | undefined): Row[] => (taxIds ?? []).map(({ type, value, country, label }, key) =>
  ({ key, type, value, country: country?.toUpperCase() ?? '', label }));

const bare = ({ value }: Row) => value.replaceAll('\0', '').trim();
const repeated = (rows: Row[], index: number) =>
  rows.slice(0, index).some(row => row.type === rows[index].type && bare(row) === bare(rows[index]));
/** The rows the sale can hold. One left out here says so on the screen: it is empty, or a repeat. */
const complete = (rows: Row[]): CustomerTaxId[] => rows.filter((row, index) => bare(row) && !repeated(rows, index))
  .map(row => ({ type: row.type, value: bare(row), ...(/^[A-Z]{2}$/.test(row.country) ? { country: row.country } : {}), ...(row.label ? { label: row.label } : {}) }));

/** A list as one text, trimmed and in capitals as the library keeps it. */
const textOf = (taxIds: CustomerTaxId[] | undefined) =>
  JSON.stringify((taxIds ?? []).map(({ type, value, country = '', label = '' }) => [type.trim(), value.trim(), country.trim().toUpperCase(), label.trim()]));

function Field({ label, className, children }: { label: string; className?: string; children: ReactNode }): JSX.Element {
  return <View className={`gap-1 ${className ?? ''}`}>
    <Text className="text-xs font-medium text-muted-foreground">{label}</Text>
    {children}
  </View>;
}

function TypeSelect({ testID, type, country, disabled, onPick }: {
  testID: string; type: string; country: string; disabled: boolean; onPick(type: string): void;
}): JSX.Element {
  const suggested = suggestedTaxIdTypes(country);
  const item = (id: string) => {
    const { label } = taxIdType(id)!;
    return <SelectItem key={id} value={id} label={label} testID={`${testID}-${id}`}><Text>{label}</Text></SelectItem>;
  };
  return (
    <Select value={{ value: type, label: taxIdType(type)?.label ?? type }} onValueChange={option => { if (option && option.value !== type) onPick(option.value); }}>
      <SelectTrigger testID={testID} accessibilityLabel="Type" className={SELECT_FACE} chevron={false} disabled={disabled}>
        <SelectValue />
        <ChevronDownIcon size={16} className="text-muted-foreground" />
      </SelectTrigger>
      <SelectContent>
        {suggested.length ? <><SelectGroup>{suggested.map(item)}</SelectGroup><SelectSeparator /></> : null}
        <SelectGroup>{TAX_ID_TYPES.filter(known => !suggested.includes(known.type)).map(known => item(known.type))}</SelectGroup>
      </SelectContent>
    </Select>
  );
}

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
    // A type list opened before the lock still picks.
    if (locked) return;
    const list = complete(next);
    const accepted = sale.setTaxIds(list);
    setRefused(!accepted);
    setRows(accepted ? next : rowsOf(customer?.taxIds));
    if (accepted) setWritten(textOf(list));
  }
  const change = (index: number, part: Partial<Row>) => write(rows.map((row, at) => at === index ? { ...row, ...part } : row));
  const countryFor = (type: string) => taxIdType(type)?.country ?? country;
  function add() {
    if (locked) return;
    const type = suggestedTaxIdTypes(country)[0] ?? 'other';
    setRows([...rows, { key: Math.max(-1, ...rows.map(row => row.key)) + 1, type, value: '', country: countryFor(type) }]);
  }

  const note = (testID: string, text: string, tone = 'text-muted-foreground') => <Text testID={testID} className={`text-sm ${tone}`}>{text}</Text>;
  return (
    <View testID="cart-tax-ids" className="gap-3">
      <Text className="text-sm font-medium text-foreground">Tax IDs</Text>
      {customer ? <>
        {tooOld ? note('cart-tax-ids-locked', 'Tax IDs on a sale need WCPOS 2.0.7 or newer on this store.') : null}
        {customer.taxIdSource === 'sale' && coupons?.some(coupon => !coupon.carried && !coupon.lines)
          ? note('cart-tax-ids-coupon', "This sale has a coupon, so the store's order won't carry the tax IDs changed here.") : null}
        {refused ? <Text testID="cart-tax-ids-error" accessibilityRole="alert" className="text-destructive">
          {sale.error || 'The tax IDs were not saved to this sale.'}</Text> : null}
        {rows.map((row, index) => {
          const id = `cart-tax-ids-${index}`;
          const type = taxIdType(row.type);
          return <View key={row.key} className="gap-2 rounded-lg border border-border p-3">
            <View className="flex-row gap-2">
              <Field label="Type" className="min-w-0 flex-1">
                <TypeSelect testID={`${id}-type`} type={row.type} country={country} disabled={locked}
                  onPick={next => change(index, { type: next, country: countryFor(next), label: undefined })} />
              </Field>
              <Field label="Country" className="w-20">
                <Input disabled={locked}><Input.Field testID={`${id}-country`} accessibilityLabel="Country" value={row.country} maxLength={2}
                  autoCapitalize="characters" onChangeText={text => change(index, { country: text.toUpperCase() })} /></Input>
              </Field>
            </View>
            <Field label="Tax ID">
              <Input disabled={locked}><Input.Field testID={`${id}-value`} accessibilityLabel="Tax ID" value={row.value} placeholder={type?.example}
                maxLength={ORDER_TAX_ID_VALUE_MAX} onChangeText={value => change(index, { value })} /></Input>
            </Field>
            {bare(row) && !matchesTaxIdFormat(row.type, bare(row))
              ? note(`${id}-warning`, `Does not match ${type?.label}. Example: ${type?.example}`, 'text-warning-text') : null}
            {bare(row) && repeated(rows, index) ? note(`${id}-duplicate`, 'This tax ID is already on this sale.', 'text-warning-text') : null}
            <Button testID={`${id}-remove`} variant="outline" size="sm" className="self-start" accessibilityLabel={`Remove tax ID ${index + 1}`}
              disabled={locked} onPress={() => write(rows.filter(other => other !== row))}><Text>Remove</Text></Button>
          </View>;
        })}
        {rows.length < ORDER_TAX_IDS_MAX ? <Button testID="cart-tax-ids-add" variant="outline" className="self-start" disabled={locked}
          onPress={add}><Text>Add tax ID</Text></Button> : null}
        {locked ? null : note('cart-tax-ids-note', 'Tax IDs change on this sale only, not on the customer.')}
      </> : note('cart-tax-ids-guest', 'A tax ID needs a customer on this sale.')}
    </View>
  );
}
