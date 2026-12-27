import type { CashierOption } from '../../components/cashier-sheet';
import type { Session } from '../auth/session';
import { databaseName } from '../catalogue/start-catalogue';
import { loadOpenCartCounts } from '../sale/open-cart-counts';
import { ordersDatabaseName } from '../sale/order-store';

export function cashierOptions(cashiers: readonly Session[], storage?: Storage): CashierOption[] {
  const counts = loadOpenCartCounts(storage);
  return cashiers.map(cashier => {
    const { uuid, displayName: name } = cashier.tokens.user;
    try {
      const parked = counts[databaseName(cashier)] ?? 0;
      const drafts = counts[ordersDatabaseName(cashier)] ?? 0;
      return { uuid, name, openCarts: parked + drafts || undefined };
    } catch { return { uuid, name }; }
  });
}
