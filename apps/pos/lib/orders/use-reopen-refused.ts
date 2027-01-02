import { createTaxContext, REOPENABLE_CODES, ReopenRefusedOrderError, reopenRefusedOrder, saleTaxContexts, taxProviderProps, type PosOrder, type ReopenRefusal } from '@tallyui/pos';
import { useCatalogue } from '../catalogue/catalogue-context';
import { useOutbox } from '../sale/outbox-context';
import { useTillStoreSettingsState } from '../sale/store-settings-context';
import { lineStockDocs } from '../stock/stock-guard';

/** `final`: pressing Reopen again cannot help. `withoutCoupon`: the sale can come back without its coupon, and what that leaves to settle. */
export type ReopenAnswer = { reopened: true }
  | { reopened: false; text: string; withoutCoupon?: { collectMinor: number; giveBackMinor: number }; final: boolean };
export type ReopenRefused = (order: PosOrder, withoutCoupon?: boolean) => Promise<ReopenAnswer>;

const SETTINGS = 'The store’s settings are not loaded yet. Try again in a moment.';
const PRODUCTS = 'A product of this sale is not on this device, so its tax can’t be worked out. Check for product changes above, then try again.';
const FAILED = 'Couldn’t reopen this sale. Try again. If it keeps failing, reload the app.';
// Typed by the library's reasons, so a new one fails the typecheck.
const REFUSALS: Record<ReopenRefusal, string> = {
  coupon_carry_inexact: 'The coupon can’t be kept at the amounts already charged.',
  open_in_cart: 'This sale is still on the till. Finish it there or close its receipt, then try again.',
  session_closed: 'This sale’s register session is closed, so it can’t be reopened here. Ask a manager to enter it in the store by hand.',
  paid_back: 'Money was already paid back on this sale, so it can’t be reopened. Ask a manager to settle it.',
  already_replaced: 'This sale was already reopened as another sale.',
  carried_draft_exists: 'This sale is already among the open orders on the till, with its coupon. Finish it there.',
  discarded_draft: 'This sale was parked and then discarded with a manager’s approval. Start a new sale instead.',
  returned_line: 'This sale holds a returned item, so it can’t be reopened here.',
  store_order: 'The store already has this order, so it can’t be reopened here.',
  not_rejected: 'The store no longer refuses this sale, so there is nothing to reopen.',
  not_found: 'This sale is no longer on this device.',
  code_not_reopenable: 'This sale can’t be reopened here.',
};

/** A reopened sale counts too: the lists hold one only when it was lost (`useRefusedOrdersRead`). */
export function isReopenableOrder(order: PosOrder): boolean {
  return order.syncStatus === 'rejected' && order.storeOrderId === undefined
    && REOPENABLE_CODES.includes(order.error?.code ?? '');
}

/** Brings a refused sale back among the open orders on the till. Undefined without an order store or a catalogue; it never throws. */
export function useReopenRefused(): ReopenRefused | undefined {
  const outbox = useOutbox();
  const { catalogue } = useCatalogue();
  const store = useTillStoreSettingsState();
  const orders = outbox.enabled ? outbox.orders : null;
  if (!orders || !catalogue) return undefined;
  return async (order, withoutCoupon) => {
    if (store.state !== 'ready') return { reopened: false, text: SETTINGS, final: false };
    const { settings } = store;
    let productUnknown = false;
    try {
      const { capabilities, connector, db } = catalogue;
      const { getId, getTaxClass } = connector.traits.product;
      const lines = order.lines.filter(line => !line.custom);
      // A line names its product by the store's id; the collection's own key is the uuid, so findByIds would find nothing.
      const ids = [...new Set(lines.map(line => Number(line.productId)))];
      const products = ids.length ? (await db.products.find({ selector: { id: { $in: ids } } }).exec()).map(doc => doc.toMutableJSON()) : [];
      // Without the coupon the library can't tell a wrong tax class from the right one (an unknown one is the standard class).
      productUnknown = settings.taxBasedOn !== undefined && lines.some(line => !lineStockDocs(products, getId, line));
      if (withoutCoupon && productUnknown) return { reopened: false, text: PRODUCTS, final: false };
      const { drafts, register_sessions: sessions } = orders.database.collections;
      await reopenRefusedOrder(order.id, {
        orders, drafts, sessions, capabilities,
        taxContext: createTaxContext(taxProviderProps(settings)),
        taxContextFor: saleTaxContexts(settings, { orderCreateVersion: capabilities?.orderCreate ?? 0 }),
        taxClassOf: (productId, variantId) => {
          const product = products.find(doc => getId(doc) === productId);
          return product && getTaxClass?.(product, variantId);
        },
      }, withoutCoupon ? { withoutCoupons: true } : undefined);
      return { reopened: true };
    } catch (error) {
      if (!(error instanceof ReopenRefusedOrderError)) return { reopened: false, text: FAILED, final: false };
      // The amount without the coupon would rest on a guessed tax class.
      if (error.reason === 'coupon_carry_inexact' && productUnknown) return { reopened: false, text: PRODUCTS, final: false };
      return { reopened: false, text: REFUSALS[error.reason], final: error.reason !== 'open_in_cart',
        ...(error.reason === 'coupon_carry_inexact'
          ? { withoutCoupon: { collectMinor: error.toCollectMinor ?? 0, giveBackMinor: error.toGiveBackMinor ?? 0 } } : {}) };
    }
  };
}
