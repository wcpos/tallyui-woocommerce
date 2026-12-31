import { createRxDatabase } from 'rxdb';
import type { RxCollection, RxStorage } from 'rxdb';
import type { Observable } from 'rxjs';
import { WEB_STORAGE_ENGINE, withStorageWatchdog, type StorageHealth } from '@tallyui/database';
import { addPosOrderCollection, addRegisterSessionCollection, cashMovementSchema, closureSchema, ensureRegister, orderDraftSchema, tenderVoidCollection } from '@tallyui/pos';
import type { PosOrder } from '@tallyui/pos';
import { appStorage, trackOpen } from '../app-storage';
import type { Session } from '../auth/session';
import { databaseName } from '../catalogue/start-catalogue';
import { REGISTER_ID } from '../register/register-id';
import { guardTenderVoids } from './tender-voids';
import { applyTenderVoids } from './voided-drafts';

export function ordersDatabaseName(session: Session): string {
  return databaseName(session).replace('tallywoo_', 'tallywoo_orders_');
}

// RxDB refuses a second open of the same name until close finishes (DB8).
// Browser Forward mounts the new provider while the old provider is still closing.
const closedByName = new Map<string, Promise<void>>();

const healthByOrders = new WeakMap<object, Observable<StorageHealth>>();

/** The storage health of the database `orders` is in; undefined for a storage without a watch (native), as `getStorageHealth` for the catalogue. */
export function getOrdersHealth(orders: object | null | undefined): Observable<StorageHealth> | undefined {
  return orders ? healthByOrders.get(orders) : undefined;
}

export async function openOrderStore(
  name: string, storage?: RxStorage<any, any>,
): Promise<{ orders: RxCollection<PosOrder>; close(): Promise<void> }> {
  const previous = closedByName.get(name);
  let release!: () => void;
  closedByName.set(name, new Promise<void>(resolve => { release = resolve; }));
  if (previous) await previous;
  let db;
  try {
    const plain = storage ?? appStorage();
    // A watch for each opening: a read sent to a closed store is never answered, so a shared one would call the next cashier's till dead.
    const watched = (plain as { tallyEngine?: string }).tallyEngine === WEB_STORAGE_ENGINE ? withStorageWatchdog(plain) : undefined;
    db = await createRxDatabase({ name, storage: watched ?? plain, multiInstance: false });
    const orders = await addPosOrderCollection(db);
    if (watched) healthByOrders.set(orders, watched.health$);
    await addRegisterSessionCollection(db);
    await db.addCollections({
      cash_movements: { schema: cashMovementSchema },
      closures: { schema: closureSchema },
      tender_voids: tenderVoidCollection(),
      drafts: { schema: orderDraftSchema },
    });
    guardTenderVoids(db.tender_voids);
    await ensureRegister(db.register_sessions, REGISTER_ID);
    await applyTenderVoids(db.drafts, db.tender_voids, orders, db.collections);
    return { orders, close: trackOpen(async () => {
      try { await orders.database.close(); } finally { release(); }
    }) };
  } catch (error) {
    try { await db?.close(); } catch {}
    release();
    throw error;
  }
}
