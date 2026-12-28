export function person(value?: { firstName?: string; lastName?: string }) {
  return [value?.firstName?.trim(), value?.lastName?.trim()].filter(Boolean).join(' ');
}

/** The buyer's name in the same order as the receipt: billing, then shipping, then the name itself. */
export function storedBuyerName(customer: { name?: string; billing?: Parameters<typeof person>[0];
  shipping?: Parameters<typeof person>[0] } | null | undefined): string | undefined {
  return person(customer?.billing) || person(customer?.shipping) || customer?.name;
}

/** v2 hooks/use-customer-name-format: the name, else the email, else Guest for a guest (no id), else "ID: {id}". */
export function orderCustomerName(customer: { id?: string; name?: string; email?: string;
  billing?: Parameters<typeof person>[0]; shipping?: Parameters<typeof person>[0] } | null | undefined): string {
  return storedBuyerName(customer) || customer?.email || (customer?.id ? `ID: ${customer.id}` : 'Guest');
}
