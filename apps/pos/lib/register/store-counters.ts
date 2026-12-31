// What this till takes over from the store's counters for a register: right total = the store's + this till's own closures.
import type { RegisterInfo } from '@tallyui/core';
import { readFresh, readRegister, type ClosureCollection, type RegisterSessionCollection } from '@tallyui/pos';

/** The store's `counters` with this till's own closures for the register added to both running totals; the number alone
 *  when the store gave no totals. The till sends no closures, so none of them is in the store's totals. Once it does,
 *  those the store holds must be left out here: a total too high can never be lowered again. A closure reserved in the
 *  register document (`host`) whose row was not read counts too, once: its row is written later with the same figures. */
export async function withOwnClosures(
  host: RegisterSessionCollection, closures: ClosureCollection, storeKey: string, registerId: string, counters: RegisterInfo['counters'],
): Promise<RegisterInfo['counters']> {
  if (!counters) return undefined;
  const { lastClosureNumber, perpetualSalesTotalMinor: sales, perpetualRefundsTotalMinor: refunds } = counters;
  if (typeof sales !== 'number' || typeof refunds !== 'number') return { lastClosureNumber };
  const rows = await readFresh(closures, { selector: { register_id: registerId } });
  // Read after the rows, and counted whether applied or not: one written between the two reads is still found here.
  const reserved = (await readRegister(host))?.stores[storeKey]?.registers?.[registerId]?.closure_reservation?.row;
  const own = rows.filter(row => (row.store_key ?? storeKey) === storeKey)
    .concat(reserved && !rows.some(row => row.id === reserved.id) ? [reserved] : []);
  return {
    lastClosureNumber,
    perpetualSalesTotalMinor: own.reduce((sum, row) => sum + row.period_sales_total_minor, sales),
    perpetualRefundsTotalMinor: own.reduce((sum, row) => sum + row.period_refunds_total_minor, refunds),
  };
}
