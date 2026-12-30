import { useState, type JSX } from 'react';
import { TextInput, View } from 'react-native';
import { Button, Text } from '@tallyui/components';
import { ORDER_META_KEY_MAX, ORDER_META_MAX, ORDER_NOTE_MAX } from '@tallyui/core';
import { INFORMATIONAL_EXTRAS_ORDER_CREATE_VERSION, type useSale } from '@tallyui/pos';
import { hasPayment } from '../lib/sale/use-park-and-resume';
import { PlusIcon } from './icons';
import { FieldLabel } from './select-chevron';

// The note's box in order-details-sheet.tsx, one line high.
const BOX = 'h-11 rounded-md border border-input bg-card px-3 text-base text-foreground web:outline-none web:focus:border-ring web:focus:ring-1 web:focus:ring-ring';

/** The sale's custom fields and the draft of a new one (v2 edit-order-meta/form.tsx, meta-data-form.tsx). Key it to the order id. */
export function OrderCustomFields({ sale, orderCreate }: {
  sale: Pick<ReturnType<typeof useSale>, 'order' | 'stage' | 'settleOnly' | 'enteredPayment' | 'setMeta'>;
  /** The order.create version the store takes; its orders carry custom fields from 12 on. */
  orderCreate: number;
}): JSX.Element | null {
  const [draft, setDraft] = useState<{ key: string; value: string } | null>(null);
  const [problem, setProblem] = useState<string>();
  const [refused, setRefused] = useState<'draft' | 'held'>(); // What the last refusal was about: the draft, or a field the sale holds.
  const fields = sale.order.meta ?? [];
  const taken = orderCreate >= INFORMATIONAL_EXTRAS_ORDER_CREATE_VERSION;
  const locked = sale.stage.kind !== 'cart' || sale.settleOnly || !!sale.enteredPayment || hasPayment(sale.order);
  if (!fields.length && (!taken || locked)) return null;

  function set(key: string, value: string | null) {
    const accepted = sale.setMeta(key, value);
    setRefused(accepted ? undefined : fields.some(field => field.key === key) ? 'held' : 'draft'); // add() never sends a held key.
    return accepted;
  }
  const edit = (part: Partial<NonNullable<typeof draft>>) => { setProblem(undefined); setRefused(about => about === 'draft' ? undefined : about); setDraft(current => current && { ...current, ...part }); };
  const close = () => { edit({}); setDraft(null); };
  function add({ key, value }: NonNullable<typeof draft>) {
    const name = key.trim();
    // The connector leaves both out of the order without a word.
    if (name.startsWith('_') || name.toLowerCase() === 'is_vat_exempt') setProblem('This key is managed by WCPOS. Choose another key.');
    else if (fields.some(field => field.key === name)) setProblem(`This sale already has ${name}. Change it above.`);
    else if (set(name, value)) close();
  }
  const hint = (testID: string, text: string) => <Text testID={testID} className="text-sm text-muted-foreground">{text}</Text>;
  const alert = (testID: string, text: string) => <Text testID={testID} accessibilityRole="alert" className="text-destructive">{text}</Text>;
  const box = (label: string, value: string, maxLength: number, onChangeText: (text: string) => void) =>
    <TextInput accessibilityLabel={label} value={value} maxLength={maxLength} onChangeText={onChangeText} className={BOX} />;

  return <View testID="order-custom-fields" className="gap-2">
    {fields.length ? <Text testID="order-custom-fields-title" className="pt-2 text-sm font-medium text-foreground">Custom fields</Text> : null}
    {fields.map(({ key, value }) => <View key={key} testID={`order-custom-field-${key}`} className="flex-row gap-3 items-center">
      <View className="w-32"><FieldLabel>{key}</FieldLabel></View>
      <View className="flex-1">{locked ? <Text>{value}</Text> : box(key, value, ORDER_NOTE_MAX, text => { set(key, text); })}</View>
      {locked ? null : <Button variant="ghost" className="h-11" accessibilityLabel={`Remove ${key}`} onPress={() => { set(key, null); }}><Text>Remove</Text></Button>}
    </View>)}
    {taken ? null : hint('order-custom-fields-old-store', "This store's plugin doesn't take custom fields, so its order won't carry them.")}
    {locked ? hint('order-custom-fields-locked', "Custom fields can't be changed once a payment has started.") : null}
    {refused ? alert('order-custom-fields-refused', 'The custom field was not changed on this sale.') : null}
    {!taken || locked || fields.length >= ORDER_META_MAX ? null : draft ? <View testID="order-custom-field-draft" className="gap-2">
      <View className="flex-row gap-3 items-center">
        <View className="w-32"><FieldLabel>Key</FieldLabel></View>
        <View className="flex-1">{box('Key', draft.key, ORDER_META_KEY_MAX, key => edit({ key }))}</View>
      </View>
      <View className="flex-row gap-3 items-center">
        <View className="w-32"><FieldLabel>Value</FieldLabel></View>
        <View className="flex-1">{box('Value', draft.value, ORDER_NOTE_MAX, value => edit({ value }))}</View>
      </View>
      {problem ? alert('order-custom-field-problem', problem) : null}
      <View className="flex-row justify-end gap-2">
        <Button testID="order-custom-field-cancel" variant="outline" className="h-11" onPress={close}><Text>Cancel</Text></Button>
        <Button testID="order-custom-field-save" className="h-11" disabled={!draft.key.trim()} onPress={() => add(draft)}><Text>Add</Text></Button>
      </View>
    </View> : <Button testID="order-custom-field-add" variant="outline" className="h-11 self-start" onPress={() => setDraft({ key: '', value: '' })}>
      <View className="flex-row items-center gap-2"><PlusIcon size={18} className="text-foreground" /><Text>Custom field</Text></View>
    </Button>}
  </View>;
}
