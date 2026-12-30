import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { View } from 'react-native';
import { CustomerTaxIdsChangedError, type Customer, type CustomerAddress, type CustomerPatch, type CustomerTaxId } from '@tallyui/core';
import { shipsToBilling, toCustomerPatch, type CustomerEditValues } from '@tallyui/pos';
import { Button, CustomerForm, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Text } from '@tallyui/components';
import { customerErrorMessage } from '../lib/customers/customer-error';
import type { CustomerSource } from '../lib/customers/customer-source';
import { hasTaxId, heldTaxIds, sameTaxIds } from '../lib/customers/save-sale-address';
import { useIsOnline } from '../lib/online/online-status';
import { INVALID_EMAIL_MESSAGE, isValidEmail } from '../lib/receipts/receipt-emails';
import { WOO_COUNTRY_OPTIONS, wooStatesFor } from '../lib/settings/woo-region-options';
import { toast } from '../lib/toast/toast';
import { complete, rowsOf, TaxIdRows, type Row } from './tax-id-rows';

export interface EditCustomerDialogProps {
  customer: Customer;
  /** Reads the customer again before tax ids are sent; without it only the connector's own check guards them. */
  get?: CustomerSource['get'];
  update: (id: string, patch: CustomerPatch) => Promise<Customer>;
  defaultCountry?: string;
  onClose(): void;
  onSaved(customer: Customer): void;
}

/** Every row that holds a number, a repeat too: `complete` of the whole list leaves a repeat out, and the store may hold one. */
const numbered = (rows: Row[]) => rows.flatMap(row => complete([row]));

/** The library's CustomerEditor with the tax ids: it has no place for them, and does not save when only they changed.
 *  `onSaved` gets the tax ids that were sent, when any were. */
function Editor({ customer, get, update, defaultCountry, onClose, onSaved }: Omit<EditCustomerDialogProps, 'onSaved'> & {
  onSaved(customer: Customer, sent?: CustomerTaxId[]): void;
}): JSX.Element {
  // `shipping` undefined is "Same as billing".
  const [values, setValues] = useState<CustomerEditValues>(() => ({
    firstName: customer.firstName ?? '', lastName: customer.lastName ?? '', email: customer.email ?? '', phone: customer.phone ?? '',
    company: customer.company, billing: customer.billing,
    shipping: shipsToBilling(customer.shipping, customer.billing) ? undefined : customer.shipping,
  }));
  /** What the store holds as far as this dialog knows: the connector refuses a save when it holds others. */
  const [seen, setSeen] = useState(() => heldTaxIds(customer));
  const [rows, setRows] = useState(() => rowsOf(seen));
  const [emailError, setEmailError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const disabled = !useIsOnline() || saving || !values.email.trim();
  const clearErrors = () => { setEmailError(undefined); setError(undefined); };
  const change = (next: Partial<CustomerEditValues>) => { setValues(v => ({ ...v, ...next })); clearErrors(); };
  const changeRows = (next: Row[]) => { setRows(next); clearErrors(); };

  async function save() {
    if (disabled || savingRef.current) return;
    const trimmed = { ...values, firstName: values.firstName.trim(), lastName: values.lastName.trim(), email: values.email.trim(),
      phone: values.phone.trim(), company: values.company?.trim() };
    if (!isValidEmail(trimmed.email)) { setEmailError(INVALID_EMAIL_MESSAGE); return; }
    const taxIds = numbered(rows);
    // Against the rows as they were first drawn: `complete` writes a number and a country its own way.
    const sent = JSON.stringify(taxIds) === JSON.stringify(numbered(rowsOf(seen))) ? undefined : taxIds;
    if (sent && sent.length > complete(rows).length) { setError('The same tax ID is in the list twice. Remove one of them, then save again.'); return; }
    const patch: CustomerPatch = { ...toCustomerPatch(customer, trimmed), ...(sent && { taxIds: sent, seenTaxIds: seen }) };
    if (!Object.keys(patch).length) { onSaved(customer); return; }
    savingRef.current = true; setSaving(true); clearErrors();
    try {
      // The connector compares only the numbers with `seenTaxIds`: another type, country, label or count would be overwritten unseen.
      if (sent && get) {
        const fresh = await get(customer.id);
        if (!mounted.current) return;
        if (fresh && !sameTaxIds(heldTaxIds(fresh), seen)) throw new CustomerTaxIdsChangedError(heldTaxIds(fresh));
      }
      const saved = await update(customer.id, patch);
      if (mounted.current) onSaved(saved, sent);
    } catch (cause) {
      if (!mounted.current) return;
      savingRef.current = false; setSaving(false);
      if (!(cause instanceof CustomerTaxIdsChangedError)) { setError(customerErrorMessage(cause, 'save')); return; }
      const stored = [...cause.taxIds];
      setRows(rowsOf([...stored, ...taxIds.filter(id => !hasTaxId([...stored, ...seen], id))]));
      setSeen(stored);
      setError("The store's tax IDs for this customer have changed. They are shown now, with the ones you added. Nothing was saved: check them, then save again.");
    }
  }

  return <>
    <DialogBody testID="customer-editor" keyboardShouldPersistTaps="handled">
      {/* `address` is the library's free-text field, which `addresses` replaces. */}
      <CustomerForm testID="customer-editor-form" values={{ ...values, address: '' }} showCompany emailError={emailError}
        onChangeField={(field, value) => change({ [field]: value })}
        addresses={{ billing: values.billing, shipping: values.shipping }} onChangeAddresses={change}
        countries={WOO_COUNTRY_OPTIONS} statesFor={wooStatesFor} defaultCountry={defaultCountry} />
      {/* As in the Add dialog; the padding is that of CustomerForm. */}
      <View testID="customer-tax-ids" className="gap-3 px-4 pb-4">
        <Text className="text-sm font-medium text-foreground">Tax IDs</Text>
        <TaxIdRows testID="customer-tax-ids" rows={rows} country={values.billing?.country || defaultCountry || ''} disabled={saving}
          duplicate="This tax ID is already in the list." onChange={changeRows} onAdd={changeRows} />
      </View>
    </DialogBody>
    {error ? <Text testID="customer-editor-error" accessibilityRole="alert" className="text-sm text-destructive">{error}</Text> : null}
    <DialogFooter>
      <Button testID="customer-editor-cancel" variant="outline" onPress={onClose}><Text>Cancel</Text></Button>
      <Button testID="customer-editor-save" disabled={disabled} aria-busy={saving} onPress={() => { void save(); }}><Text>Save</Text></Button>
    </DialogFooter>
  </>;
}

// v2 customers/edit/edit-customer.tsx:28 titles the sheet "Edit {name}"; v2 autosaves and has Delete and Sync
// in its footer; ours has an explicit Save, as @tallyui 4.2.0's editor does.
export function EditCustomerDialog({ customer, get, update, defaultCountry, onClose, onSaved }: EditCustomerDialogProps): JSX.Element {
  // 4.2.0's address Remove may carry identity values toCustomerPatch copied from changed top-level fields.
  // The connector writes "" for every missing Woo address key (toWooAddress), including person fields.
  // v2 clears only address lines (address-rows.tsx:109-112), so an emptied address keeps its person fields.
  const kept = (stored: CustomerAddress | undefined, billing: boolean): CustomerAddress => {
    const from = stored ?? {};
    const fields = ['firstName', 'lastName', 'company', 'phone', ...(billing ? ['email'] as const : [])] as const;
    return Object.fromEntries(fields.flatMap(field => {
      const value = (from as Record<string, string | undefined>)[field];
      return value ? [[field, value]] : [];
    })) as CustomerAddress;
  };
  const emptied = (address: CustomerAddress | undefined, patch: CustomerPatch) => {
    if (address === undefined) return false;
    const rest = Object.keys(address).filter(k =>
      !((k === 'firstName' || k === 'lastName' || k === 'email') && address[k] === patch[k]));
    return rest.length === 0;
  };
  // An emptied shipping falls back to billing's person fields only when it is linked: v2 writes the stored shipping as
  // billing's copy in the same patch while the row reads "Same as billing" (customers/edit/form.tsx:56-62, rule 5),
  // and its clear keeps billing's person fields (address-rows.tsx:103-108). 4.2.0 sends shipping: {} only as that
  // link (toCustomerPatch: no own shipping left, so it copies the emptied billing); with no stored billing it stays {}.
  const save = (id: string, patch: CustomerPatch) => update(id, {
    ...patch,
    ...(emptied(patch.billing, patch) ? { billing: { ...kept(customer.billing, true), ...patch.billing } } : {}),
    ...(emptied(patch.shipping, patch) ? { shipping: { ...kept(customer.shipping ?? customer.billing, false), ...patch.shipping } } : {}),
  });
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      {/* v2 record-dialog/index.tsx:63 uses size xl (560px), as the add customer sheet does. */}
      <DialogContent side="right" testID="edit-customer-dialog" className="max-w-[560px]">
        <DialogHeader><DialogTitle>{`Edit ${customer.name || customer.email}`}</DialogTitle></DialogHeader>
        <Editor key={customer.id} customer={customer} get={get} update={save} defaultCountry={defaultCountry} onClose={onClose}
          onSaved={(saved, sent) => {
            const title = `${saved.name || saved.email} saved`, held = heldTaxIds(saved);
            const kept = !sent || (held.length === sent.length && sent.every(id => hasTaxId(held, id)) && held.every(id => hasTaxId(sent, id)));
            if (sent || saved !== customer) toast(kept ? { type: 'success', title }
              : { type: 'warning', title, description: "The store holds other tax IDs than the ones here. Check them in the store's admin." });
            onSaved(saved);
            onClose();
          }} />
      </DialogContent>
    </Dialog>
  );
}
