import { createRxDatabase } from 'rxdb';
import type { RxCollection, RxStorage } from 'rxdb';
import { addPosOrderCollection, addRegisterSessionCollection, cashMovementSchema, closureSchema, ensureRegister, orderDraftSchema, tenderVoidCollection } from '@tallyui/pos';
import type { PosOrder } from '@tallyui/pos';
import { appStorage } from '../app-storage';
import type { Session } from '../auth/session';
import { databaseName } from '../catalogue/start-catalogue';
import { REGISTER_ID } from '../register/register-id';
import { guardTenderVoids } from './tender-voids';

export function ordersDatabaseName(session: Session): string {
  return databaseName(session).replace('tallywoo_', 'tallywoo_orders_');
}

export async function openOrderStore(
  name: string, storage?: RxStorage<any, any>,
): Promise<{ orders: RxCollection<PosOrder>; close(): Promise<void> }> {
  const db = await createRxDatabase({ name, storage: storage ?? appStorage(), multiInstance: false });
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
  return { orders, async close() { await db.close(); } };
}
