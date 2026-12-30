import type { CustomerAddress } from '@tallyui/core';

/** v2's hasAddress (orders/view/sections/customer.tsx): a state, phone or email alone is no address. */
export function hasAddress(address: CustomerAddress | undefined): address is CustomerAddress {
  return !!address && [address.firstName, address.lastName, address.company, address.address1, address.address2,
    address.city, address.postcode, address.country].some(field => field?.trim());
}

/** v2's addressKey: the place alone, so another name or company at the same place is the same address. */
export function addressKey(address: CustomerAddress | undefined): string {
  return [address?.address1, address?.address2, address?.city, address?.state, address?.postcode, address?.country]
    .map(field => field?.trim().toLowerCase()).filter(Boolean).join('|');
}
