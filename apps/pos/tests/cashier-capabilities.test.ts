import { expect, test, vi } from 'vitest';
import { CREATE_CUSTOMERS_DENIED, CREATE_CUSTOMERS_DENIED_DEMO, DEMO_STORE_HOME, canEditStock, canViewExpectedCash, canViewOthersSales, createCustomersBlockedReason, deriveSellingCapabilities, deriveUserCapabilities, editCustomersBlockedReason, fetchCashierCapabilities, fetchPluginRights, REPORTS_DENIED, reportsBlockedReason } from '../lib/auth/capabilities';
import type { CashierCapabilities } from '../lib/auth/capabilities';
import type { Session } from '../lib/auth/session';

const session: Session = {
  site: { name: 'Store', home: 'https://shop.example', wpApiUrl: 'https://shop.example/wp-json',
    wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2', authUrl: 'https://shop.example/wcpos-auth/' },
  tokens: { accessToken: 't1', refreshToken: 'refresh', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Cashier' } },
};
const headers = { Authorization: 'Bearer t1' };

test('reads and normalises the cashier capabilities using the given headers', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
    id: 2, capabilities: ['create_customers', '', 7, 'edit_users', 'create_customers'],
  }));
  expect(await fetchCashierCapabilities(session, headers, fetchImpl as unknown as typeof fetch)).toEqual({
    known: true, granted: ['create_customers', 'edit_users'],
  });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${session.site.wcposApiUrl}/cashier/2`, { headers });
  expect(fetchImpl.mock.calls[0][1]?.headers).toBe(headers);
});

test.each([
  { name: 'fetch rejects', fetchImpl: async () => { throw new Error('offline'); },
    reason: 'Could not read your permissions from the store.', failure: 'offline' },
  { name: 'HTTP 401', fetchImpl: async () => new Response(null, { status: 401 }),
    reason: 'Could not read your permissions from the store (HTTP 401).', failure: 'expired' },
  { name: 'HTTP 403', fetchImpl: async () => new Response(null, { status: 403 }),
    reason: 'Could not read your permissions from the store (HTTP 403).', failure: 'refused' },
  { name: 'HTTP 500', fetchImpl: async () => new Response(null, { status: 500 }),
    reason: 'Could not read your permissions from the store (HTTP 500).' },
  { name: 'invalid JSON', fetchImpl: async () => new Response('<html>', { status: 200 }),
    reason: 'The store sent an unreadable permission list.' },
  { name: 'null body', fetchImpl: async () => Response.json(null),
    reason: 'The store sent an unreadable permission list.' },
  { name: 'string capabilities', fetchImpl: async () => Response.json({ capabilities: 'edit_users' }),
    reason: 'The store sent an unreadable permission list.' },
  { name: 'null capabilities', fetchImpl: async () => Response.json({ capabilities: null }),
    reason: 'The store sent an unreadable permission list.' },
  { name: 'absent capabilities', fetchImpl: async () => Response.json({ id: 2 }),
    reason: "This store's WCPOS plugin does not report your permissions. Update the plugin to unlock this.", unreported: true },
])('returns the exact unknown reason for $name', async ({ fetchImpl, reason, failure, unreported }) => {
  expect(await fetchCashierCapabilities(session, headers, fetchImpl)).toStrictEqual({ known: false, reason, ...(failure && { failure }), ...(unreported && { unreported }) });
});

test.each<CashierCapabilities>([
  { known: false, reason: 'Unavailable', registry: true },
  { known: true, granted: [], registry: true },
])('closes every gate for $known with no grants', cashier => {
  expect(deriveUserCapabilities(cashier)).toEqual({
    canEditProducts: false,
    canDeleteProducts: false,
    canEditVariations: false,
    canCreateProducts: false,
    canDeleteVariations: false,
    canEditCoupons: false,
    canCreateCoupons: false,
    canDeleteCoupons: false,
    canEditCustomers: false,
    canCreateCustomers: false,
    canDeleteCustomers: false,
    canReopenSales: false,
    canEditOrderStatus: false,
  });
});

test('only reopen_woocommerce_pos_sales permits editing a store order', () => {
  expect(deriveUserCapabilities({ known: true, granted: ['edit_shop_orders'], registry: true }).canReopenSales).toBe(false);
  expect(deriveUserCapabilities({ known: true, granted: ['reopen_woocommerce_pos_sales'], registry: true }).canReopenSales).toBe(true);
  // A plugin before 2.1.0 has no such permission to grant.
  for (const registry of [{ registry: false }, {}]) {
    for (const cashier of [{ known: true, granted: [], ...registry }, { known: false, reason: 'Unavailable', ...registry }] as const) {
      expect(deriveUserCapabilities(cashier)).toMatchObject({ canReopenSales: true, canEditProducts: false });
    }
  }
});

test('only edit_woocommerce_pos_order_status permits a status change with a registry', () => {
  expect(deriveUserCapabilities({ known: true, registry: true, granted: ['reopen_woocommerce_pos_sales'] }).canEditOrderStatus).toBe(false);
  expect(deriveUserCapabilities({ known: true, registry: true, granted: ['edit_woocommerce_pos_order_status'] }).canEditOrderStatus).toBe(true);
  expect(deriveUserCapabilities({ known: true, registry: false, granted: [] }).canEditOrderStatus).toBe(true);
  expect(deriveUserCapabilities({ known: false, reason: 'Unavailable' }).canEditOrderStatus).toBe(true);
});

test.each(['create_customers', 'promote_users'])('%s permits creating customers', capability => {
  expect(deriveUserCapabilities({ known: true, granted: [capability] }).canCreateCustomers).toBe(true);
});

test('product editing requires all plural grants and variation editing also needs edit_product', () => {
  const granted = ['edit_products', 'edit_others_products', 'edit_published_products'];
  expect(deriveUserCapabilities({ known: true, granted })).toMatchObject({ canEditProducts: true, canEditVariations: false });
  expect(deriveUserCapabilities({ known: true, granted: [...granted, 'edit_product'] }).canEditVariations).toBe(true);
  expect(deriveUserCapabilities({ known: true, granted: granted.filter(c => c !== 'edit_others_products') }).canEditProducts).toBe(false);
});

test.each<{ name: string; cashier: CashierCapabilities; may: boolean }>([
  { name: 'no registry, not listed', cashier: { known: true, granted: [] }, may: true },
  { name: 'registry false, not listed', cashier: { known: true, granted: [], registry: false }, may: true },
  { name: 'no registry, unread list', cashier: { known: false, reason: 'Unavailable' }, may: true },
  { name: 'registry false, unread list', cashier: { known: false, reason: 'Unavailable', registry: false }, may: true },
  { name: 'registry, listed', cashier: { known: true, granted: ['edit_woocommerce_pos_stock'], registry: true }, may: true },
  { name: 'registry, not listed', cashier: { known: true, granted: ['edit_products'], registry: true }, may: false },
  { name: 'registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: true }, may: false },
])('C1: editing stock with $name is $may', ({ cashier, may }) => {
  expect(canEditStock(cashier)).toBe(may);
});

test('explains unknown and denied creation, and leaves permitted creation unblocked', () => {
  expect(createCustomersBlockedReason({ known: false, reason: 'Unavailable' })).toBe('Unavailable');
  expect(CREATE_CUSTOMERS_DENIED).toBe("You don't have permission to create customers. An administrator can grant it in WP Admin > POS > Settings > Access.");
  expect(createCustomersBlockedReason({ known: true, granted: [] })).toBe(CREATE_CUSTOMERS_DENIED);
  expect(createCustomersBlockedReason({ known: true, granted: ['create_customers'] })).toBeUndefined();
});

test('explains unknown and denied customer editing, and leaves permitted editing unblocked', () => {
  expect(editCustomersBlockedReason({ known: false, reason: 'Unavailable' })).toBe('Unavailable');
  expect(editCustomersBlockedReason({ known: true, granted: ['create_customers'] }))
    .toBe("You don't have permission to edit customers. An administrator can grant it in WP Admin > POS > Settings > Access.");
  expect(editCustomersBlockedReason({ known: true, granted: ['edit_users'] })).toBeUndefined();
});

test("the demo store says its cashier can't create customers; every other store keeps v2's line", () => {
  expect(createCustomersBlockedReason({ known: true, granted: [] }, DEMO_STORE_HOME)).toBe(CREATE_CUSTOMERS_DENIED_DEMO);
  expect(createCustomersBlockedReason({ known: true, granted: [] }, 'https://example.com')).toBe(CREATE_CUSTOMERS_DENIED);
  expect(createCustomersBlockedReason({ known: true, granted: [] })).toBe(CREATE_CUSTOMERS_DENIED);
  expect(createCustomersBlockedReason({ known: true, granted: [] }, 'https://tally-woo-demo.wcpos.com.evil.example')).toBe(CREATE_CUSTOMERS_DENIED);
  expect(createCustomersBlockedReason({ known: true, granted: ['create_customers'] }, DEMO_STORE_HOME)).toBeUndefined();
  expect(createCustomersBlockedReason({ known: false, reason: 'x' }, DEMO_STORE_HOME)).toBe('x');
  expect(CREATE_CUSTOMERS_DENIED_DEMO).toBe('Creating customers is turned off on this demo store.');
});

const SELLING = {
  canApplyDiscounts: 'apply_woocommerce_pos_discounts',
  canEditPrices: 'edit_woocommerce_pos_prices',
  canApplyCoupons: 'apply_woocommerce_pos_coupons',
  canAddCustomLines: 'add_woocommerce_pos_custom_lines',
  canVoidSales: 'void_woocommerce_pos_sales',
  canEditTaxes: 'edit_woocommerce_pos_taxes',
};
/** Every selling gate, open where `open` says so. */
const gates = (open: (gate: string) => boolean) => Object.fromEntries(Object.keys(SELLING).map(gate => [gate, open(gate)]));

test.each<{ name: string; cashier: CashierCapabilities; open: boolean }>([
  { name: 'no registry, nothing granted', cashier: { known: true, granted: [] }, open: true },
  { name: 'registry false, nothing granted', cashier: { known: true, granted: [], registry: false }, open: true },
  { name: 'no registry, unread list', cashier: { known: false, reason: 'Unavailable' }, open: true },
  { name: 'registry, nothing granted', cashier: { known: true, granted: [], registry: true }, open: false },
  { name: 'registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: true }, open: false },
])('selling gates: $name gives $open', ({ cashier, open }) => {
  expect(deriveSellingCapabilities(cashier)).toEqual(gates(() => open));
});

test.each(Object.entries(SELLING))('%s opens on %s alone', (gate, capability) => {
  expect(deriveSellingCapabilities({ known: true, granted: [capability], registry: true })).toEqual(gates(g => g === gate));
});

test.each<{ name: string; reply: () => Response; registry: boolean; reports?: true }>([
  ...['2.1.0', '2.1.0-beta.1', '3.0.0', '10.0.0', 'v2.1.0', ' 2.1.0', ' v2.1.0 ', 'V2.1.0']
    .map(version => ({ name: JSON.stringify(version), reply: () => Response.json({ wcpos_version: version }), registry: true, reports: true as const })),
  ...['nonsense', '', 'v', '2', 1.9]
    .map(version => ({ name: JSON.stringify(version), reply: () => Response.json({ wcpos_version: version }), registry: true })),
  ...['2.0.0', '2.0.0-beta.1', '2.0.9', 'v2.0.9']
    .map(version => ({ name: JSON.stringify(version), reply: () => Response.json({ wcpos_version: version }), registry: false, reports: true as const })),
  ...['1.10.20', '1.11.10', '1.9.0', ' 1.9.0 ']
    .map(version => ({ name: JSON.stringify(version), reply: () => Response.json({ wcpos_version: version }), registry: false })),
  { name: 'a missing field', reply: () => Response.json({ name: 'Store' }), registry: false },
  { name: 'HTTP 404', reply: () => Response.json({ wcpos_version: '2.1.0' }, { status: 404 }), registry: false },
  { name: 'a thrown request', reply: () => { throw new Error('offline'); }, registry: true },
  { name: 'an aborted request', reply: () => { throw new DOMException('Timed out', 'TimeoutError'); }, registry: true },
  { name: 'HTTP 500', reply: () => Response.json({ wcpos_version: '2.0.9' }, { status: 500 }), registry: true },
  { name: 'HTTP 503', reply: () => Response.json({ wcpos_version: '2.0.9' }, { status: 503 }), registry: true },
  { name: 'invalid JSON', reply: () => new Response('<html>'), registry: true },
  { name: 'a null body', reply: () => Response.json(null), registry: true },
  { name: 'an array body', reply: () => Response.json([]), registry: true },
  { name: 'a string body', reply: () => Response.json('2.0.9'), registry: true },
])('C-1: the plugin rights on $name are registry $registry, reports $reports', async ({ reply, registry, reports }) => {
  const fetchImpl = vi.fn<typeof fetch>(async () => reply());
  expect(await fetchPluginRights(session, headers, fetchImpl as unknown as typeof fetch)).toStrictEqual({ registry, ...(reports && { reports }) });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${session.site.wcposApiUrl}/site`, { headers });
});

const VIEW_REPORTS = 'view_woocommerce_pos_reports';
const UNREAD = 'Could not read your permissions from the store (HTTP 500).';
test.each<{ name: string; cashier: CashierCapabilities; reason: string | undefined }>([
  { name: 'reports absent, right lacking', cashier: { known: true, granted: [] }, reason: undefined },
  { name: 'reports absent, right held', cashier: { known: true, granted: [VIEW_REPORTS] }, reason: undefined },
  { name: 'reports absent, unread list', cashier: { known: false, reason: UNREAD }, reason: undefined },
  { name: 'reports false, right lacking', cashier: { known: true, granted: [], reports: false }, reason: undefined },
  { name: 'reports false, unread list', cashier: { known: false, reason: UNREAD, reports: false }, reason: undefined },
  { name: 'reports true, right held', cashier: { known: true, granted: [VIEW_REPORTS], reports: true }, reason: undefined },
  { name: 'reports true, right lacking', cashier: { known: true, granted: ['edit_users'], reports: true },
    reason: 'Report access is not permitted. An administrator can grant it in WP Admin > POS > Settings > Access. Then press Refresh permissions in Store health > Database.' },
  { name: 'reports true, unread list', cashier: { known: false, reason: UNREAD, reports: true }, reason: `${UNREAD} Reload the app to try again.` },
  { name: 'a registry without reports, right held', cashier: { known: true, granted: [VIEW_REPORTS], registry: true }, reason: undefined },
  { name: 'reports true, only expected cash held', cashier: { known: true, granted: ['view_woocommerce_pos_expected_cash'], reports: true }, reason: REPORTS_DENIED },
])('C-2: Reports with $name', ({ cashier, reason }) => {
  expect(reportsBlockedReason(cashier)).toBe(reason);
});

const VIEW_OTHERS = 'view_others_woocommerce_pos_sales';
test.each<{ name: string; cashier: CashierCapabilities; allowed: boolean }>([
  { name: 'no registry, nothing granted', cashier: { known: true, granted: [] }, allowed: true },
  { name: 'no registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: false }, allowed: true },
  { name: 'registry, granted', cashier: { known: true, granted: [VIEW_OTHERS], registry: true }, allowed: true },
  { name: 'registry, not granted', cashier: { known: true, granted: ['void_woocommerce_pos_sales'], registry: true }, allowed: false },
  { name: 'registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: true }, allowed: false },
])("others' sales: $name gives $allowed", ({ cashier, allowed }) => {
  expect(canViewOthersSales(cashier)).toBe(allowed);
});

const EXPECTED_CASH = 'view_woocommerce_pos_expected_cash';
const REPORTS = 'view_woocommerce_pos_reports';
test.each<{ name: string; cashier: CashierCapabilities | undefined; allowed: boolean }>([
  { name: 'registry, its own right', cashier: { known: true, granted: [EXPECTED_CASH], registry: true }, allowed: true },
  { name: 'registry, the reports right only', cashier: { known: true, granted: [REPORTS], registry: true }, allowed: false },
  { name: 'no registry, the reports right', cashier: { known: true, granted: [REPORTS], registry: false }, allowed: true },
  { name: 'no registry, its own right only', cashier: { known: true, granted: [EXPECTED_CASH] }, allowed: false },
  { name: 'registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: true }, allowed: false },
  { name: 'no registry, unread list', cashier: { known: false, reason: 'Unavailable', registry: false }, allowed: false },
  { name: 'no list yet', cashier: undefined, allowed: false },
])('expected cash: $name gives $allowed', ({ cashier, allowed }) => {
  expect(canViewExpectedCash(cashier)).toBe(allowed);
});
