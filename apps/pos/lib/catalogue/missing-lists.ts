import { readLeftOver } from '../sale/one-copy-at-start';
import type { ParkedCartCollection } from '../sale/parked-carts';

/** The local lists this start could not open. Their rows stay stored; a later start tries them again. */
export interface MissingLists {
  parkedCarts: boolean;
  receiptEmails: boolean;
  /** The names of the missing settings, as the notice says them. */
  settings: string[];
}

export const EMAILS_OFF = 'Sending receipts by email is off: the waiting emails could not be opened.';

const missedKey = (databaseName: string) => `tallywoo.parked-missed.${databaseName}`;

/** A start ran without the parked sales, and the cashier has not confirmed yet that they are back. */
export function parkedWereMissed(databaseName: string): boolean {
  try { return localStorage.getItem(missedKey(databaseName)) !== null; } catch { return false; }
}

export function clearParkedMissed(databaseName: string): void {
  try { localStorage.removeItem(missedKey(databaseName)); } catch {}
}

/** Notes a start without the list; for one that has it again, counts the parked sales that are back. Never rejects. */
export async function parkedCameBack(databaseName: string, parkedCarts: ParkedCartCollection | undefined): Promise<number> {
  try {
    if (!parkedCarts) localStorage.setItem(missedKey(databaseName), '1');
    if (!parkedCarts || !parkedWereMissed(databaseName)) return 0;
    const leftOver = new Set(readLeftOver(databaseName));
    const count = (await parkedCarts.find().exec()).filter(({ id }) => !leftOver.has(id)).length;
    if (!count) clearParkedMissed(databaseName);
    return count;
  } catch { return 0; }
}
