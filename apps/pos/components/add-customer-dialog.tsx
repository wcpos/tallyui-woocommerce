import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { View } from 'react-native';
import { shipsToBilling, toCustomerInput } from '@tallyui/pos';
import type { CustomerEditValues, CustomerSummary } from '@tallyui/pos';
import type { CustomerAddress } from '@tallyui/core';
import { Button, CustomerForm, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Loader, Text } from '@tallyui/components';
import type { AddressEditorValue } from '@tallyui/components';
import { customerErrorMessage } from '../lib/customers/customer-error';
import type { CustomerSource } from '../lib/customers/customer-source';
import { saleCustomer } from '../lib/customers/sale-customer';
import { hasTaxId, heldTaxIds } from '../lib/customers/save-sale-address';
import { WOO_COUNTRY_OPTIONS, wooStatesFor } from '../lib/settings/woo-region-options';
import { toast } from '../lib/toast/toast';
import { INVALID_EMAIL_MESSAGE, isValidEmail } from '../lib/receipts/receipt-emails';
import { complete, TaxIdRows, type Row } from './tax-id-rows';

export interface AddCustomerDialogProps {
  source: CustomerSource;
  onClose(): void;
  /** v2 pos/cart/add-customer.tsx: the cart's Add new customer attaches the saved customer to the order. */
  onCreated?(customer: CustomerSummary): void;
  /** The customer was saved after this dialog was gone: called instead of the two above, so a list can be read again. */
  onSavedLate?(): void;
  /** The store's base country, where a new address starts. */
  defaultCountry?: string;
}

/** The billing address as the form draws and saves it. WooCommerce has one phone and one company for a customer, so
 *  `values.billing` holds neither: the fields at the top are the only copies. */
const drawnBilling = ({ billing, phone, company }: CustomerEditValues): CustomerAddress | undefined =>
  billing && { ...billing, ...(phone ? { phone } : {}), ...(company ? { company } : {}) };

function withAddresses(values: CustomerEditValues, next: AddressEditorValue): CustomerEditValues {
  if (!next.billing) return { ...values, ...next };
  if (!values.billing) {
    // Add reports the country only: the phone and company at the top stay.
    const added = { ...values, ...next };
    // The library now reads once if it says "Same as billing", so a shipping address that matches must not stay behind that line.
    return shipsToBilling(added.shipping, drawnBilling(added)) ? { ...added, shipping: undefined } : added;
  }
  const { phone = '', company = '', ...billing } = next.billing;
  return { ...values, ...next, phone, company, billing };
}

// v2 packages/core/src/screens/main/customers/add.tsx, and the cart + menu's add-customer.tsx (with onCreated).
export function AddCustomerDialog({ source, onClose, onCreated, onSavedLate, defaultCountry }: AddCustomerDialogProps): JSX.Element {
  // `shipping` undefined is "Same as billing".
  const [values, setValues] = useState<CustomerEditValues>({ firstName: '', lastName: '', email: '', phone: '', company: '' });
  const [taxIdRows, setTaxIdRows] = useState<Row[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function save() {
    if (savingRef.current) return;
    const email = values.email.trim();
    // v2 customer-form.tsx:39 `email: z.string().email()`: zod 4 rejects "" and non-addresses with one copy.
    if (!isValidEmail(email)) { setError(INVALID_EMAIL_MESSAGE); return; }
    setError(undefined);
    try {
      savingRef.current = true; setSaving(true);
      const trimmed = { ...values, email, firstName: values.firstName.trim(), lastName: values.lastName.trim(),
        phone: values.phone.trim(), company: values.company?.trim() };
      const taxIds = complete(taxIdRows);
      const created = await source.create({ ...toCustomerInput({ ...trimmed, billing: drawnBilling(trimmed) }), ...(taxIds.length ? { taxIds } : {}) });
      const title = `${created.name || email} saved`, held = heldTaxIds(created);
      // An older plugin ignores the field without an error.
      toast(taxIds.every(id => hasTaxId(held, id)) ? { type: 'success', title }
        : { type: 'warning', title, description: "The store did not keep every tax ID. Check them in the store's admin." });
      // Too late: another sale may be open by now, and onClose would close what the cashier has opened since.
      if (!mounted.current) { onSavedLate?.(); return; }
      onCreated?.(saleCustomer(created));
      onClose();
    } catch (cause) {
      savingRef.current = false; setSaving(false);
      toast({ type: 'error', title: 'Failed to save customer', description: customerErrorMessage(cause, 'save') });
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
      {/* v2 customers/add.tsx:88 is a right sheet, size xl (560px, apps/main/global.css:53), titled "Add Customer";
          the cart's pos/cart/add-customer.tsx:190-197 is size lg (TallyUI's max-w-lg), titled "Add new customer". */}
      <DialogContent side="right" testID="add-customer-dialog" className={onCreated ? undefined : 'max-w-[560px]'}>
        <DialogHeader><DialogTitle>{onCreated ? 'Add new customer' : 'Add Customer'}</DialogTitle></DialogHeader>
        {/* v2 form-errors.tsx:32-35, above the fields (customer-form.tsx:153): a bad-tone Notice (none in TallyUI
            3.20.1) titled common.please_fix_the_following_errors, one row per error with the raw path. */}
        {error ? (
          <View testID="customer-form-error" accessibilityRole="alert">
            <Text className="text-destructive">Please fix the following errors:</Text>
            <Text testID="customer-form-error-email" className="text-muted-foreground">{'\u2022'} email: {error}</Text>
          </View>
        ) : null}
        <DialogBody testID="customer-form-body" keyboardShouldPersistTaps="handled">
          {/* `address` is the library's free-text field, which `addresses` replaces. */}
          <CustomerForm testID="customer-form" values={{ ...values, address: '' }} showCompany
            onChangeField={(field, value) => setValues(v => ({ ...v, [field]: value }))}
            addresses={{ billing: drawnBilling(values), shipping: values.shipping }} onChangeAddresses={next => setValues(v => withAddresses(v, next))}
            countries={WOO_COUNTRY_OPTIONS} statesFor={wooStatesFor} defaultCountry={defaultCountry} />
          {/* v2 customer-form.tsx's Tax ID row, drawn as in the cart: CustomerForm's own has no suggested types and no format warning.
              The padding is that of CustomerForm. */}
          <View testID="customer-tax-ids" className="gap-3 px-4 pb-4">
            <Text className="text-sm font-medium text-foreground">Tax IDs</Text>
            <TaxIdRows testID="customer-tax-ids" rows={taxIdRows} country={values.billing?.country || defaultCountry || ''} disabled={saving}
              duplicate="This tax ID is already in the list." onChange={setTaxIdRows} onAdd={setTaxIdRows} />
          </View>
        </DialogBody>
        <DialogFooter>
          <Button testID="customer-form-close" variant="outline" onPress={onClose}><Text>Cancel</Text></Button>
          {/* v2 packages/core/src/screens/main/customers/add.tsx:95-105 and pos/cart/add-customer.tsx:158-168;
              packages/components/src/dialog/index.tsx:363-420 puts the busy intent after Cancel in the footer. */}
          <Button testID="customer-form-add" disabled={saving} aria-busy={saving} onPress={() => { void save(); }}>
            {saving ? <Loader size="sm" testID="customer-form-add-spinner" /> : null}
            <Text>Add Customer</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
