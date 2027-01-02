// The app rail's areas, in v2's rail order (WCPOS monorepo `apps/main/app/(app)/(drawer)/_layout.tsx`; Support last, :146).
// Logs lives under Store health (/health/logs), as in v2, so it has no rail item.
export type RailKey = 'pos' | 'products' | 'orders' | 'coupons' | 'customers' | 'reports' | 'health' | 'settings' | 'support';

/** Top group, then foot group, in rail order. */
export const RAIL_TOP: readonly RailKey[] = ['pos', 'products', 'orders', 'coupons', 'customers', 'reports'];
export const RAIL_FOOT: readonly RailKey[] = ['health', 'settings', 'support'];

// An area's root. Store health and Settings redirect to their first page; railKeyForPath matches their pages by prefix.
export const RAIL_HREF: Record<RailKey, string> = {
  pos: '/catalogue', products: '/products', orders: '/orders', coupons: '/coupons', customers: '/customers', reports: '/reports',
  health: '/health', settings: '/settings', support: '/support',
};

export const RAIL_LABEL: Record<RailKey, string> = {
  pos: 'POS', products: 'Products', orders: 'Orders', coupons: 'Coupons', customers: 'Customers', reports: 'Reports',
  health: 'Store health', settings: 'Settings', support: 'Support',
};

const RAIL_KEYS: readonly RailKey[] = [...RAIL_TOP, ...RAIL_FOOT];

/** The area a pathname belongs to: an exact match or a match followed by '/'; null outside the areas. */
export function railKeyForPath(pathname: string): RailKey | null {
  return RAIL_KEYS.find(key => pathname === RAIL_HREF[key] || pathname.startsWith(`${RAIL_HREF[key]}/`)) ?? null;
}

export interface RailStep { method: 'push' | 'replace' | 'dismissTo'; href: string }

// catalogue.tsx pushes areas over the POS so the POS stays mounted and the cart survives; the rail keeps
// that: back to the POS dismisses to it, the POS pushes an area, and an area replaces an area, so the
// stack stays at most POS plus one area.
// The sign-out question relies on this single mounted till: its leave check is one handler for the whole app
// (lib/sale/before-leave.ts), so with two tills "Sign out anyway" could pass a payment running in the other (#1109).
/** null when from === to; to 'pos' → dismissTo '/catalogue'; from 'pos' → push; otherwise replace. */
export function railNavigation(from: RailKey, to: RailKey): RailStep | null {
  if (from === to) return null;
  if (to === 'pos') return { method: 'dismissTo', href: RAIL_HREF.pos };
  if (from === 'pos') return { method: 'push', href: RAIL_HREF[to] };
  return { method: 'replace', href: RAIL_HREF[to] };
}
