import type { JSX, ReactNode } from 'react';
import { View } from 'react-native';
import { ORDER_TAX_ID_VALUE_MAX, ORDER_TAX_IDS_MAX, type CustomerTaxId } from '@tallyui/core';
import { Button, Input, Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue, Text } from '@tallyui/components';
import { matchesTaxIdFormat, suggestedTaxIdTypes, TAX_ID_TYPES, taxIdType } from '../lib/customers/tax-id-types';
import { ChevronDownIcon, SELECT_FACE } from './select-chevron';

export interface Row { key: number; type: string; value: string; country: string; label?: string }

export const rowsOf = (taxIds: CustomerTaxId[] | undefined): Row[] => (taxIds ?? []).map(({ type, value, country, label }, key) =>
  ({ key, type, value, country: country?.toUpperCase() ?? '', label }));

const bare = ({ value }: Row) => value.replaceAll('\0', '').trim();
const repeated = (rows: Row[], index: number) =>
  rows.slice(0, index).some(row => row.type === rows[index].type && bare(row) === bare(rows[index]));
/** The rows a sale or a customer can hold. One left out here says so on the screen: it is empty, or a repeat. */
export const complete = (rows: Row[]): CustomerTaxId[] => rows.filter((row, index) => bare(row) && !repeated(rows, index))
  .map(row => ({ type: row.type, value: bare(row), ...(/^[A-Z]{2}$/.test(row.country) ? { country: row.country } : {}), ...(row.label ? { label: row.label } : {}) }));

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

/** Tax ids as v2 draws them, and the button that adds one. The list is the caller's: this only says what it should become. */
export function TaxIdRows({ testID, rows, country, disabled, duplicate, onChange, onAdd }: {
  /** Begins every test id in here. */
  testID: string;
  rows: Row[];
  /** Decides the types offered first, and the country of a new row. */
  country: string;
  disabled: boolean;
  /** The sentence under a row that repeats an earlier one. */
  duplicate: string;
  /** A row was changed or removed. */
  onChange(rows: Row[]): void;
  /** An empty row was added: the complete rows are the same as before. */
  onAdd(rows: Row[]): void;
}): JSX.Element {
  const countryFor = (type: string) => taxIdType(type)?.country ?? country;
  // A type list opened before the lock still picks.
  const write = (next: Row[]) => { if (!disabled) onChange(next); };
  const change = (index: number, part: Partial<Row>) => write(rows.map((row, at) => at === index ? { ...row, ...part } : row));
  function add() {
    if (disabled) return;
    const type = suggestedTaxIdTypes(country)[0] ?? 'other';
    onAdd([...rows, { key: Math.max(-1, ...rows.map(row => row.key)) + 1, type, value: '', country: countryFor(type) }]);
  }

  const warning = (id: string, text: string) => <Text testID={id} className="text-sm text-warning-text">{text}</Text>;
  return <>
    {rows.map((row, index) => {
      const id = `${testID}-${index}`;
      const type = taxIdType(row.type);
      return <View key={row.key} className="gap-2 rounded-lg border border-border p-3">
        <View className="flex-row gap-2">
          <Field label="Type" className="min-w-0 flex-1">
            <TypeSelect testID={`${id}-type`} type={row.type} country={country} disabled={disabled}
              onPick={next => change(index, { type: next, country: countryFor(next), label: undefined })} />
          </Field>
          <Field label="Country" className="w-20">
            <Input disabled={disabled}><Input.Field testID={`${id}-country`} accessibilityLabel="Country" value={row.country} maxLength={2}
              autoCapitalize="characters" onChangeText={text => change(index, { country: text.toUpperCase() })} /></Input>
          </Field>
        </View>
        <Field label="Tax ID">
          <Input disabled={disabled}><Input.Field testID={`${id}-value`} accessibilityLabel="Tax ID" value={row.value} placeholder={type?.example}
            maxLength={ORDER_TAX_ID_VALUE_MAX} onChangeText={value => change(index, { value })} /></Input>
        </Field>
        {bare(row) && !matchesTaxIdFormat(row.type, bare(row))
          ? warning(`${id}-warning`, `Does not match ${type?.label}. Example: ${type?.example}`) : null}
        {bare(row) && repeated(rows, index) ? warning(`${id}-duplicate`, duplicate) : null}
        <Button testID={`${id}-remove`} variant="outline" size="sm" className="self-start" accessibilityLabel={`Remove tax ID ${index + 1}`}
          disabled={disabled} onPress={() => write(rows.filter(other => other !== row))}><Text>Remove</Text></Button>
      </View>;
    })}
    {rows.length < ORDER_TAX_IDS_MAX ? <Button testID={`${testID}-add`} variant="outline" className="self-start" disabled={disabled}
      onPress={add}><Text>Add tax ID</Text></Button> : null}
  </>;
}
