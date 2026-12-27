import { ORDER_TAX_IDS_MAX, ORDER_TAX_ID_TYPE_MAX, ORDER_TAX_ID_VALUE_MAX, type CustomerTaxId } from '@tallyui/core';

/** The library's limit for a label, which it does not export. */
const TAX_ID_LABEL_MAX = 255;

/**
 * The tax ids a customer brings to a sale: the whole list, or none when the library would refuse it. It refuses the customer,
 * or later the payment, for such a list (TAX_IDS_INVALID), and its own check (cleanTaxIds) is not exported, so this repeats it.
 * Never a part of the list: a sale that shows two of three numbers would be wrong. The customer's own stay at the store.
 */
export function saleTaxIds(taxIds: CustomerTaxId[] | undefined): { taxIds?: CustomerTaxId[] } {
  if (!taxIds?.length || taxIds.length > ORDER_TAX_IDS_MAX) return {};
  const seen = new Set<string>();
  for (const taxId of taxIds) {
    const [type, value, country, label] = [taxId.type, taxId.value, taxId.country ?? '', taxId.label ?? ''].map(field => field.trim());
    const key = JSON.stringify([type, value]);
    if (!type || !value || type.length > ORDER_TAX_ID_TYPE_MAX || value.length > ORDER_TAX_ID_VALUE_MAX || label.length > TAX_ID_LABEL_MAX
      || seen.has(key) || (country && !/^[a-z]{2}$/i.test(country)) || [type, value, label].some(field => field.includes('\u0000'))) return {};
    seen.add(key);
  }
  return { taxIds };
}
