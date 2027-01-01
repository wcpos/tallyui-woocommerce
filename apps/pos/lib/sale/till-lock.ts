import { toast } from '../toast/toast';

/** Why the till refuses an add: it has no register, the register is closed (a price check) or its drawer is being counted. */
export type TillLock = 'closed' | 'counting' | 'unbound' | null;
// v2 core.json:1231-1232 (pos_products.price_check_only_until_open / counting_items_after_count) and pos_products.no_register_bound.
export const LOCKED_COPY = { closed: 'Price check only until the register is open.',
  counting: 'Counting the drawer. Items can be added after the count.',
  unbound: 'This device has no register yet. Choose a register to sell.' } as const;

/** v2 use-action-context.ts:86-98, from the rendered session: sessions on with no register bound (`unbound`) locks, as checkout could never complete the
 *  sale; sessions off never lock. v2 locks on no session and on counting alone; here every status but open locks, as this till parks an unpaid cart
 *  when no session can take it. */
export function tillLock(register: { enabled: boolean; unbound?: boolean; session: { status: string } | null } | null | undefined): TillLock {
  if (register?.unbound) return 'unbound';
  if (!register?.enabled) return null;
  const status = register.session?.status;
  return status === 'open' ? null : status === 'counting' ? 'counting' : 'closed';
}

/** v2 use-add-product.ts:28-45: one info toast per refusal, its id shared so repeated taps update it in place. */
export function refuseLockedAdd(lock: TillLock): boolean {
  if (lock) toast({ id: lock === 'counting' ? 'pos-counting-refused' : 'pos-price-check-refused', type: 'info', title: LOCKED_COPY[lock] });
  return lock !== null;
}
