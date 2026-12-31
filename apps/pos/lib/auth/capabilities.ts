import { fetchWithDeadline } from '../online/fetch-with-deadline';
import type { Session } from './session';

// `registry`: true on WCPOS 2.1.0 or later, whose plugin grants the selling permissions; absent or false on an older
// plugin, which has none to grant.
// `reports`: true when the plugin is known to have the reports permission (WCPOS 2.0.0 or later); absent otherwise.
// `failure`: why the list could not be read; absent for any other status and an unreadable answer.
// `unreported`: the plugin answers but reports no permissions, so asking again is pointless.
export type CashierCapabilities =
  | { known: true; granted: readonly string[]; registry?: boolean; reports?: boolean }
  | { known: false; reason: string; failure?: 'offline' | 'expired' | 'refused'; unreported?: true; registry?: boolean; reports?: boolean };

export interface UserCapabilities {
  canEditProducts: boolean;
  canDeleteProducts: boolean;
  canEditVariations: boolean;
  canCreateProducts: boolean;
  canDeleteVariations: boolean;
  canEditCoupons: boolean;
  canCreateCoupons: boolean;
  canDeleteCoupons: boolean;
  canEditCustomers: boolean;
  canCreateCustomers: boolean;
  canDeleteCustomers: boolean;
  canReopenSales: boolean;
  canEditOrderStatus: boolean;
}

/** What the cashier may do to a cart, from WCPOS 2.1.0's permission registry. */
export interface SellingCapabilities {
  canApplyDiscounts: boolean;
  canEditPrices: boolean;
  canApplyCoupons: boolean;
  canAddCustomLines: boolean;
  canVoidSales: boolean;
  canEditTaxes: boolean;
}

export const DISCOUNTS_DENIED: string = "You don't have permission to apply discounts. An administrator can grant it in WP Admin > POS > Settings > Access.";
export const EDIT_PRODUCTS_DENIED: string = "You don't have permission to edit products. An administrator can grant it in WP Admin > POS > Settings > Access.";
export const CREATE_CUSTOMERS_DENIED: string = "You don't have permission to create customers. An administrator can grant it in WP Admin > POS > Settings > Access.";
export const EDIT_CUSTOMERS_DENIED: string = "You don't have permission to edit customers. An administrator can grant it in WP Admin > POS > Settings > Access.";
export const REPORTS_DENIED: string = 'Report access is not permitted. An administrator can grant it in WP Admin > POS > Settings > Access. Then press Refresh permissions in Store health > Database.';
// The public demo's store (ADR 0007): its cashier is locked down, so no one on the demo can grant this.
export const DEMO_STORE_HOME = 'https://tally-woo-demo.wcpos.com';
// The demo's denied message does not suggest asking an administrator to grant access.
export const CREATE_CUSTOMERS_DENIED_DEMO: string = 'Creating customers is turned off on this demo store.';

export async function fetchCashierCapabilities(
  session: Session, headers: Record<string, string>, fetchImpl: typeof fetch = fetchWithDeadline,
): Promise<CashierCapabilities> {
  let response: Response;
  try {
    response = await fetchImpl(`${session.site.wcposApiUrl}/cashier/${session.tokens.user.id}`, { headers });
  } catch {
    return { known: false, reason: 'Could not read your permissions from the store.', failure: 'offline' };
  }
  if (!response.ok) return {
    known: false, reason: `Could not read your permissions from the store (HTTP ${response.status}).`,
    ...(response.status === 401 && { failure: 'expired' }), ...(response.status === 403 && { failure: 'refused' }),
  };
  const unreadable = 'The store sent an unreadable permission list.';
  try {
    const body = await response.json();
    if (body === null || typeof body !== 'object') return { known: false, reason: unreadable };
    if (body.capabilities === undefined) return {
      known: false, reason: "This store's WCPOS plugin does not report your permissions. Update the plugin to unlock this.",
      unreported: true,
    };
    if (!Array.isArray(body.capabilities)) return { known: false, reason: unreadable };
    const granted = [...new Set((body.capabilities as unknown[]).filter((c: unknown): c is string => typeof c === 'string' && c.length > 0))];
    return { known: true, granted };
  } catch {
    return { known: false, reason: unreadable };
  }
}

/** `registry`: the plugin has the permission registry (2.1.0 or later); an unreadable answer counts as having it, so it never opens
 *  the gates (ADR 0006). `reports`: it has the reports permission (2.0.0 or later), only when its version was read. */
export async function fetchPluginRights(
  session: Session, headers: Record<string, string>, fetchImpl: typeof fetch = fetchWithDeadline,
): Promise<{ registry: boolean; reports?: true }> {
  try {
    const response = await fetchImpl(`${session.site.wcposApiUrl}/site`, { headers });
    if (response.status === 404) return { registry: false }; // a plugin with no such route is older
    if (response.status !== 200) return { registry: true };
    const body = await response.json();
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return { registry: true };
    if (body.wcpos_version === undefined) return { registry: false };
    if (typeof body.wcpos_version !== 'string') return { registry: true };
    // Major and minor only, as in v2 (utils/src/permission-registry.ts), so 2.1.0-beta.1 has the registry. Unlike v2,
    // which reads "nonsense" as older, a version with no major and minor counts as having it.
    const version = /^v?(\d+)\.(\d+)/i.exec(body.wcpos_version.trim());
    if (!version) return { registry: true };
    const major = Number(version[1]);
    return { registry: major > 2 || (major === 2 && Number(version[2]) >= 1), ...(major >= 2 && { reports: true }) };
  } catch {
    return { registry: true };
  }
}

export function deriveSellingCapabilities(cashier: CashierCapabilities): SellingCapabilities {
  const has = (c: string) => cashier.registry !== true || (cashier.known && cashier.granted.includes(c));
  return {
    canApplyDiscounts: has('apply_woocommerce_pos_discounts'),
    canEditPrices: has('edit_woocommerce_pos_prices'),
    canApplyCoupons: has('apply_woocommerce_pos_coupons'),
    canAddCustomLines: has('add_woocommerce_pos_custom_lines'),
    canVoidSales: has('void_woocommerce_pos_sales'),
    canEditTaxes: has('edit_woocommerce_pos_taxes'),
  };
}

/** v2's canEditStock (user-capabilities.ts:135): only a plugin with the registry has this permission; unread stays closed there (ADR 0006). */
export function canEditStock(cashier: CashierCapabilities): boolean {
  return cashier.registry !== true || (cashier.known && cashier.granted.includes('edit_woocommerce_pos_stock'));
}

/** Whether the cashier may see other cashiers' sales (v2 user-capabilities.ts:118); an unread list fails closed (ADR 0006). */
export function canViewOthersSales(cashier: CashierCapabilities): boolean {
  return cashier.registry !== true || (cashier.known && cashier.granted.includes('view_others_woocommerce_pos_sales'));
}

/** Whether the cashier may see what the drawer should hold (v2 canViewExpectedCash): its own permission with the registry,
 *  the reports one before it. An unread list gives false both times. */
export function canViewExpectedCash(cashier: CashierCapabilities | undefined): boolean {
  return !!cashier?.known && cashier.granted.includes(
    cashier.registry === true ? 'view_woocommerce_pos_expected_cash' : 'view_woocommerce_pos_reports');
}

/** Why this cashier sees no Reports, or undefined. Only a plugin known to have the permission gates; an unread list stays closed there (ADR 0006). */
export function reportsBlockedReason(cashier: CashierCapabilities): string | undefined {
  if (cashier.reports !== true) return undefined;
  if (!cashier.known) return `${cashier.reason} Reload the app to try again.`;
  return cashier.granted.includes('view_woocommerce_pos_reports') ? undefined : REPORTS_DENIED;
}

export function deriveUserCapabilities(cashier: CashierCapabilities): UserCapabilities {
  const granted = new Set(cashier.known ? cashier.granted : []);
  // Unknown fails closed by ADR 0006, where v2 fails open.
  const has = (c: string) => cashier.known && granted.has(c);
  const canEditProducts = has('edit_products') && has('edit_others_products') && has('edit_published_products');
  const canDeleteProducts = has('delete_products') && has('delete_others_products') && has('delete_published_products');
  return {
    canEditProducts,
    canDeleteProducts,
    canEditVariations: canEditProducts && has('edit_product'),
    canCreateProducts: has('publish_products') && has('edit_products'),
    canDeleteVariations: canDeleteProducts && has('delete_product'),
    canEditCoupons: has('edit_shop_coupons') && has('edit_others_shop_coupons') && has('edit_published_shop_coupons'),
    canCreateCoupons: has('publish_shop_coupons') && has('edit_shop_coupons'),
    canDeleteCoupons: has('delete_shop_coupons') && has('delete_others_shop_coupons') && has('delete_published_shop_coupons'),
    canEditCustomers: has('edit_users'),
    canCreateCustomers: has('create_customers') || has('promote_users'),
    canDeleteCustomers: has('delete_users'),
    // v2's rule (user-capabilities.ts): a plugin before 2.1.0 has no such permission to grant, so it does not gate.
    canReopenSales: cashier.registry !== true || has('reopen_woocommerce_pos_sales'),
    canEditOrderStatus: cashier.registry !== true || has('edit_woocommerce_pos_order_status'),
  };
}

export function createCustomersBlockedReason(cashier: CashierCapabilities, siteHome?: string): string | undefined {
  if (!cashier.known) return cashier.reason;
  if (deriveUserCapabilities(cashier).canCreateCustomers) return undefined;
  return siteHome === DEMO_STORE_HOME ? CREATE_CUSTOMERS_DENIED_DEMO : CREATE_CUSTOMERS_DENIED;
}

export function editCustomersBlockedReason(cashier: CashierCapabilities): string | undefined {
  if (!cashier.known) return cashier.reason;
  return deriveUserCapabilities(cashier).canEditCustomers ? undefined : EDIT_CUSTOMERS_DENIED;
}
