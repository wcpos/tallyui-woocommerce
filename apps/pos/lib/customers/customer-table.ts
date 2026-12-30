import type { Customer } from '@tallyui/core';
import { getInitials } from '../cashier/initials';

// v2 customers/index.tsx:51-60 CUSTOMER_SORT_FIELDS that a store Customer carries.
export type CustomerSortField = 'id' | 'first_name' | 'last_name' | 'email' | 'role' | 'username' | 'date_created_gmt' | 'date_modified_gmt';
export interface CustomerSort { field: CustomerSortField; direction: 'asc' | 'desc' }
// v2 packages/core/src/screens/main/customers/index.tsx default sort.
export const DEFAULT_CUSTOMER_SORT: CustomerSort = { field: 'last_name', direction: 'asc' };

const SORT_KEY: Record<Exclude<CustomerSortField, 'id' | 'date_created_gmt' | 'date_modified_gmt'>, 'firstName' | 'lastName' | 'email' | 'role' | 'username'> = {
  first_name: 'firstName',
  last_name: 'lastName',
  email: 'email',
  role: 'role',
  username: 'username',
};

export function storeSort({ field, direction }: CustomerSort, sorts?: readonly string[]) {
  const name = field === 'date_created_gmt' ? 'date_created' as const : field;
  return name !== 'id' && name !== 'role' && name !== 'username' && name !== 'date_modified_gmt' && sorts?.includes(name) ? { field: name, dir: direction } : undefined; // Core's CustomerSort has none of the four.
}

// v2 packages/components/src/avatar/index.tsx getInitials, with cells/avatar.tsx's email-local-part fallback.
export function customerInitials(customer: Pick<Customer, 'name' | 'email'>): string {
  const email = customer.email ?? '';
  return getInitials(email && customer.name === email ? email.split('@')[0] : customer.name);
}

// v2 packages/core/src/screens/main/customers/index.tsx sorting, applied to the loaded results.
// id sorts numerically; the dates by time (Customer.createdAt and modifiedAt, ISO 8601), a customer with no readable date first.
export function sortCustomers(customers: readonly Customer[], sort: CustomerSort): Customer[] {
  const { field } = sort;
  const sign = sort.direction === 'desc' ? -1 : 1;
  const time = (c: Customer, at = Date.parse((field === 'date_modified_gmt' ? c.modifiedAt : c.createdAt) ?? '')) => (Number.isNaN(at) ? -Infinity : at);
  const byField = (a: Customer, b: Customer) => field === 'id' ? 0
    : field === 'date_created_gmt' || field === 'date_modified_gmt' ? Math.sign(time(a) - time(b)) || 0
    : (a[SORT_KEY[field]] ?? '').localeCompare(b[SORT_KEY[field]] ?? '', undefined, { sensitivity: 'base' });
  return [...customers].sort((a, b) => sign * (byField(a, b) || a.id.localeCompare(b.id, undefined, { numeric: true })));
}
