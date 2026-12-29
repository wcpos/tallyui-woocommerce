import type { Customer } from '@tallyui/core';
import type { CustomerSummary } from '@tallyui/pos';
import { saleTaxIds } from './sale-tax-ids';

/** What a sale takes of a store customer, picked from the list or just created: the addresses set its tax. */
export function saleCustomer(customer: Customer): CustomerSummary {
  return { id: customer.id, name: customer.name, ...(customer.email ? { email: customer.email } : {}),
    ...(customer.billing ? { billing: customer.billing } : {}), ...(customer.shipping ? { shipping: customer.shipping } : {}),
    ...saleTaxIds(customer.taxIds) };
}
