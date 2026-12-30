import { createRxDatabase } from 'rxdb';
import type { RxCollection, RxStorage } from 'rxdb';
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

export async function openOrderStore(
  name: string, storage?: RxStorage<any, any>,
): Promise<{ orders: RxCollection<PosOrder>; close(): Promise<void> }> {
  const previous = closedByName.get(name);
  let release!: () => void;
  closedByName.set(name, new Promise<void>(resolve => { release = resolve; }));
  if (previous) await previous;
  let db;
  try {
    db = await createRxDatabase({ name, storage: storage ?? appStorage(), multiInstance: false });
    const orders = await addPosOrderCollection(db);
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
