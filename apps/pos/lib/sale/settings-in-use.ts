import type { StoreSettings } from '@tallyui/core';
import { deepEqual } from 'rxdb/plugins/utils';
import { storeDecimalsMismatch } from './store-decimals';

export function settingsInUse(used: StoreSettings | undefined, read: StoreSettings | undefined, sale: StoreSettings | null): StoreSettings | undefined {
  if (!read) return undefined;
  if (sale) return sale;
  if (!used) return read;
  if (deepEqual(used, read)) return used;
  if ((used.currency !== read.currency || used.moneyFormat?.decimals !== read.moneyFormat?.decimals) && storeDecimalsMismatch(used) === null) return used;
  return read;
}

export function settingsWaiting(used: StoreSettings | undefined, read: StoreSettings | undefined): 'sale' | 'reload' | undefined {
  if (!used || !read || deepEqual(used, read)) return undefined;
  return used.currency !== read.currency || used.moneyFormat?.decimals !== read.moneyFormat?.decimals ? 'reload' : 'sale';
}
