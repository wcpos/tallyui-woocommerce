import { expect, test } from 'vitest';
import type { Session } from '../lib/auth/session';
import { cashierOptions } from '../lib/cashier/cashier-options';
import { databaseName } from '../lib/catalogue/start-catalogue';
import { saveOpenCartCount } from '../lib/sale/open-cart-counts';
import { ordersDatabaseName } from '../lib/sale/order-store';
import { memoryStorage } from './memory-storage';

const cashiers: Session[] = [1, 2, 3, 4].map(id => ({
  site: { name: 'Store', home: 'https://shop.example', wpApiUrl: '', wcposApiUrl: '', authUrl: '' },
  tokens: { accessToken: 'access', refreshToken: 'refresh', expiresAt: 2000000000,
    user: { id, uuid: `cashier-${id}`, displayName: `Cashier ${id}` } },
}));

test('parked carts and kept drafts are added up', () => {
  const storage = memoryStorage();
  saveOpenCartCount(databaseName(cashiers[0]), 2, storage);
  saveOpenCartCount(ordersDatabaseName(cashiers[0]), 1, storage);
  saveOpenCartCount(databaseName(cashiers[1]), 2, storage);
  saveOpenCartCount(ordersDatabaseName(cashiers[2]), 1, storage);
  expect(cashierOptions(cashiers, storage).map(row => row.openCarts)).toEqual([3, 2, 1, undefined]);
});

test('a session whose database name cannot be made keeps its row without a number', () => {
  const damaged = { ...cashiers[0], site: { ...cashiers[0].site, home: null as never } };
  expect(cashierOptions([damaged], memoryStorage())).toEqual([{ uuid: 'cashier-1', name: 'Cashier 1' }]);
});
