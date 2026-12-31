import { useCallback, useMemo } from 'react';
import type { ProductEdit, SyncContext, TallyConnector } from '@tallyui/core';
import { useProductEdit, type ProductEditController } from '@tallyui/pos';
import { canEditStock, deriveUserCapabilities, EDIT_PRODUCTS_DENIED, type CashierCapabilities } from '../auth/capabilities';
import type { Session } from '../auth/session';
import type { Catalogue } from '../catalogue/start-catalogue';

// WooCommerce moves the parent product's modified time only after it has answered a variation's save, so the pull sent
// at once can miss the change; this second one finds it.
export const VARIATION_PULL_AGAIN_MS = 5_000;

export interface StockEdit {
  edit: ProductEditController | null;
  /** Why a product row, or a variation row, cannot be edited; undefined when the record itself may be. */
  productDenied?: string;
  variationDenied?: string;
}

/** The connector's product edit, with a pull after every write: the products collection is written by its replication
 *  only, so the table's rows change when the pull brings the product. */
function pullAfterUpdate(catalogue: Catalogue): ProductEdit | undefined {
  const { productEdit } = catalogue.connector;
  if (!productEdit) return undefined;
  // catalogue.replication changes after a re-download, so each pull reads it anew.
  const pull = () => catalogue.replication.reSync();
  return {
    read: (context, target) => productEdit.read(context, target),
    async update(context, target, change) {
      try {
        return await productEdit.update(context, target, change);
      } finally {
        // Also after a failure, which does not prove that nothing was written.
        pull();
        // Not cleared on unmount: the change must reach the till when the cashier has left the screen too.
        if (target.variantId !== undefined) setTimeout(pull, VARIATION_PULL_AGAIN_MS);
      }
    },
  };
}

/** One context object per connector, site and cashier. A save takes the headers again for its write, so they read the
 *  newest token of the cashier who made it, never that of another who has taken the till since. */
function useCashierContext(connector: TallyConnector | undefined, session: Session | null): SyncContext | null {
  const url = session?.site.wcposApiUrl;
  const userId = session?.tokens.user.id;
  const own = useMemo(() => {
    if (!connector || !session) return null;
    const holder: { session: Session; context: SyncContext } = { session, context: {
      connectorId: connector.id, baseUrl: session.site.wcposApiUrl,
      get headers() { return { ...connector.auth.getHeaders({ token: holder.session.tokens.accessToken }) }; },
    } };
    return holder;
  }, [connector, url, userId]);
  // After a switch or a sign-out the old holder is no longer reached, so it keeps its own cashier's last token.
  if (own && session) own.session = session;
  return own?.context ?? null;
}

/** Stock edits through the store's API for the Products table. Unknown permissions stay closed (ADR 0006). `now` is the
 *  cashier's permissions of now; without them those of the catalogue's start count. */
export function useStockEdit(catalogue: Catalogue | null | undefined, session: Session | null, now?: CashierCapabilities): StockEdit {
  const permissions: CashierCapabilities = now ?? catalogue?.cashier ?? { known: false, reason: '' };
  const { canEditProducts, canEditVariations } = deriveUserCapabilities(permissions);
  // useProductEdit starts over when one of these changes identity, so each is stable between renders.
  const productEdit = useMemo(() => catalogue ? pullAfterUpdate(catalogue) : undefined, [catalogue]);
  const context = useCashierContext(catalogue?.connector, session);
  const targetOf = useCallback((doc: unknown) => {
    const { id, variationOf } = doc as { id: number; variationOf?: unknown };
    if (typeof variationOf !== 'number') return { productId: String(id) };
    return canEditVariations ? { productId: String(variationOf), variantId: String(id) } : null;
  }, [canEditVariations]);
  const user = session?.tokens.user;
  const cashier = user && catalogue && canEditStock(permissions) && canEditProducts
    ? { id: String(user.id), name: user.displayName, permissions: ['editProducts' as const] } : null;
  const edit = useProductEdit({ productEdit, context, cashier, targetOf });
  // As v2, the hint is for a record the cashier may not edit; one who lacks only the stock permission gets none.
  return useMemo(() => ({
    edit,
    productDenied: canEditProducts ? undefined : EDIT_PRODUCTS_DENIED,
    variationDenied: canEditVariations ? undefined : EDIT_PRODUCTS_DENIED,
  }), [edit, canEditProducts, canEditVariations]);
}
