import type { CashierOption } from '../../components/cashier-sheet';
import type { Session } from '../auth/session';
import { databaseName } from '../catalogue/start-catalogue';
import { loadOpenCartCounts } from '../sale/open-cart-counts';

export function cashierOptions(cashiers: readonly Session[], storage?: Storage): CashierOption[] {
  const counts = loadOpenCartCounts(storage);
  return cashiers.map(cashier => {
    const { uuid, displayName: name } = cashier.tokens.user;
    try {
      return { uuid, name, openCarts: counts[databaseName(cashier)] };
    } catch { return { uuid, name }; }
  });
}
