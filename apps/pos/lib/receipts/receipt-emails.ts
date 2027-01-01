import { useEffect } from 'react';
import { readFresh, type PosOrder } from '@tallyui/pos';
import type { RxCollection, RxJsonSchema } from 'rxdb';
import { copiedOrderId, copyId } from '../sale/parked-carts';
import type { ReceiptMailer } from './receipt-mailer';
import { classifyEmailSendError, type EmailSendFailure } from './classify-email-error';

/** v2 packages/utils/src/outbox-backoff.ts: give up after this many sends; the row becomes failed. */
export const MAX_SEND_ATTEMPTS = 6;
/** v2 outbox-backoff.ts: the first retry lands 30 s after the failure, doubling from there. */
export const BASE_BACKOFF_MS = 30_000;
/** v2 outbox-backoff.ts: ceiling, so a till offline overnight retries every 15 minutes. */
export const MAX_BACKOFF_MS = 15 * 60_000;
/** v2 packages/query/src/receipt-email-queue/queue.ts: spacing between two sends in one pass. */
export const SEND_SPACING_MS = 1_000;
export function backoffMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(exponent, 20), MAX_BACKOFF_MS);
}

const defaultNow = () => Date.now();
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** What a send's result writes to its row. */
type SendResult = Partial<ReceiptEmail>;
// The sends of this page whose result is not on their row yet, by database name and row id: no mount may requeue or
// re-post them (v2 queue.ts `claimedRows`). By name, since the next sign-in opens the database as a new collection.
// A send ends with no result when its row was not there to claim any more: nothing was posted.
const inFlight = new Map<string, Promise<SendResult | undefined>>();
const flightPrefix = (collection: ReceiptEmailCollection) => `${collection.database.name}|`;

/** Writes the result to the row if it still waits for it, then ends the entry; a closed database leaves both to the next mount, a failed write to the next `followSends`. */
async function writeResult(collection: ReceiptEmailCollection, id: string, send: Promise<SendResult | undefined>, result: SendResult) {
  const key = flightPrefix(collection) + id;
  try {
    const doc = await collection.findOne(id).exec();
    // Two mounts may write the same result: the second finds the row, or the entry, moved on.
    await doc?.incrementalModify(latest => latest.status === 'sending' && inFlight.get(key) === send ? { ...latest, ...result } : latest);
    if (inFlight.get(key) === send) inFlight.delete(key);
  } catch (cause) {
    if (!collection.closed) console.warn('The result of a receipt email was not written; it is tried again', cause);
  }
}

export interface ReceiptEmail {
  id: string;
  email: string;
  status: 'queued' | 'sending' | 'sent' | 'failed';
  queuedAt: string;
  attempts: number;
  nextAttemptAt?: string;
  lastAttemptAt?: string;
  /** v2 receipt/email.tsx "Save email to the customer" (core.json receipt.save_email_to_billing_address); read by the sender in a later job. */
  saveToBilling?: boolean;
  /** The store's order id when the row was queued from a store order; without it the sender finds the id through the local sale. */
  storeOrderId?: string;
  sentAt?: string;
  error?: string;
}

export type ReceiptEmailCollection = RxCollection<ReceiptEmail>;
export const receiptEmailSchema: RxJsonSchema<ReceiptEmail> = {
  version: 2, primaryKey: 'id', type: 'object',
  properties: {
    id: { type: 'string', maxLength: 64 },
    email: { type: 'string' },
    status: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed'] },
    queuedAt: { type: 'string', maxLength: 32 },
    attempts: { type: 'integer', minimum: 0 },
    nextAttemptAt: { type: 'string' },
    lastAttemptAt: { type: 'string' },
    saveToBilling: { type: 'boolean' },
    storeOrderId: { type: 'string' },
    sentAt: { type: 'string' }, error: { type: 'string' },
  },
  required: ['id', 'email', 'status', 'queuedAt', 'attempts'],
  indexes: ['queuedAt'],
};
export const receiptEmailMigrationStrategies = { 1: (doc: any) => ({ ...doc, attempts: 0 }), 2: (doc: any) => doc };

/** zod 4's `z.string().email()` pattern (zod/v4/core/regexes `email`): v2 receipt/email.tsx validates the address with it. */
const EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
/** zod 4's English message for that check, the copy v2's dialog shows under the field. */
export const INVALID_EMAIL_MESSAGE = 'Invalid email address';
/** v2's email rule on the trimmed value: one @, a local part, a dotted domain, no spaces. */
export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export const emailOrderId = (id: string): string => copiedOrderId(id) ?? id;
const orderQuery = (orderId: string) => ({ selector: { id: { $gte: orderId, $lt: `${orderId}~~` } } });
export const emailsOfOrder = (collection: ReceiptEmailCollection, orderId: string) =>
  collection.find(orderQuery(orderId));
const lastWrite = new WeakMap<ReceiptEmailCollection, Promise<unknown>>();

export async function queueReceiptEmail(collection: ReceiptEmailCollection, orderId: string, email: string, now = new Date(),
  options: { saveToBilling?: boolean; storeOrderId?: string; replaces?: string } = {}) {
  const trimmed = email.trim();
  if (!isValidEmail(trimmed)) throw new Error(INVALID_EMAIL_MESSAGE);
  const write = (lastWrite.get(collection) ?? Promise.resolve()).then(async () => {
    const rows = (await readFresh(collection, orderQuery(orderId))).filter(row => emailOrderId(row.id) === orderId);
    const plain = rows.find(row => row.id === orderId);
    const id = rows.find(row => row.email === trimmed)?.id ??
      rows.find(row => row.id === options.replaces && row.status === 'failed')?.id ??
      (!plain || plain.status === 'sent' ? orderId : copyId(orderId));
    return collection.upsert({ id, email: trimmed, status: 'queued', queuedAt: now.toISOString(), attempts: 0,
      saveToBilling: options.saveToBilling === true, ...(options.storeOrderId ? { storeOrderId: options.storeOrderId } : {}) });
  });
  lastWrite.set(collection, write.catch(() => undefined));
  return write;
}

export function useReceiptEmailSender({ collection, mailer, orders, now = defaultNow, sleep = defaultSleep }: {
  collection: ReceiptEmailCollection | null; mailer: ReceiptMailer | null; orders: RxCollection<PosOrder> | null;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
}) {
  useEffect(() => {
    if (!collection || !mailer || !orders) return;
    let stopped = false, ready = false, running = false, pending = false;
    const writers = new Set<Promise<SendResult | undefined>>();
    async function tick() {
      if (stopped || !ready) return;
      if (running) { pending = true; return; }
      running = true;
      let transportDown = false;
      let posted = 0;
      // Sign-out closes the databases separately. Only a rejection from the one that closed is expected.
      let source: ReceiptEmailCollection | RxCollection<PosOrder> = collection!;
      try {
        const docs = await collection!.find({ selector: { status: 'queued' }, sort: [{ queuedAt: 'asc' }] }).exec();
        for (const doc of docs) {
          if (stopped) return;
          source = orders!;
          const order = await orders!.findOne(emailOrderId(doc.id)).exec();
          source = collection!;
          const orderId = doc.storeOrderId ?? order?.serverRefs?.orderId;
          if (!orderId || stopped || navigator.onLine === false) continue;
          const next = doc.getLatest().nextAttemptAt;
          if (next && Date.parse(next) > now()) continue;
          if (posted > 0) await sleep(SEND_SPACING_MS);
          if (stopped) return;
          const current = doc.getLatest();
          if (current.deleted || current.status !== 'queued') continue;
          const key = flightPrefix(collection!) + current.id;
          if (inFlight.has(key)) continue;
          const send = (async (): Promise<SendResult | undefined> => {
            let claimed = false;
            const row = await current.incrementalModify(latest => {
              claimed = !latest._deleted && latest.status === 'queued';
              return claimed ? { ...latest, status: 'sending' } : latest;
            });
            // RxDB may write a new request together with the claim: the row is then queued again.
            if (!claimed || row.deleted || row.status !== 'sending') return undefined;
            const attempts = row.attempts + 1;
            const attemptedAt = new Date(now()).toISOString();
            let failure: EmailSendFailure | undefined;
            try { await mailer!.send(orderId, row.email, row.saveToBilling ? { saveToBilling: true } : undefined); } catch (cause) { failure = classifyEmailSendError(cause); }
            if (!failure) return { status: 'sent', attempts, lastAttemptAt: attemptedAt, sentAt: attemptedAt, error: '' };
            if (failure.kind === 'permanent' || attempts >= MAX_SEND_ATTEMPTS) return { status: 'failed', attempts, lastAttemptAt: attemptedAt,
              error: failure.kind === 'permanent' ? failure.reason : `${failure.reason} (gave up after ${attempts} tries)` };
            return { status: 'queued', attempts, lastAttemptAt: attemptedAt,
              nextAttemptAt: new Date(now() + backoffMs(attempts)).toISOString(), error: failure.reason };
          })();
          inFlight.set(key, send);
          writers.add(send);
          let result: SendResult | undefined;
          try {
            result = await send;
            if (result) await writeResult(collection!, current.id, send, result);
          } finally {
            writers.delete(send);
            // The row never became `sending`, so nothing was posted.
            if (!result) inFlight.delete(key);
          }
          if (!result) continue;
          posted += 1;
          if (result.status === 'queued') { transportDown = true; break; }
        }
      } catch (cause) {
        if (!source.closed) throw cause;
      } finally {
        running = false;
        if (pending) { pending = false; if (!transportDown) void tick(); }
      }
    }
    const queueChanges = collection.$.subscribe(() => { void tick(); });
    const orderChanges = orders.$.subscribe(() => { void tick(); });
    const online = () => { followSends(); void tick(); };
    window.addEventListener('online', online);
    const interval = setInterval(online, 30_000);
    // Sends an earlier mount left under way, and results whose write failed: they go to this collection. One that never started writes nothing.
    const prefix = flightPrefix(collection);
    const followSends = () => {
      for (const [key, send] of inFlight) {
        if (!key.startsWith(prefix) || writers.has(send)) continue;
        writers.add(send);
        void send.then(result => result && writeResult(collection, key.slice(prefix.length), send, result), () => {})
          .finally(() => writers.delete(send));
      }
    };
    followSends();
    void (async () => {
      const interrupted = await collection.find({ selector: { status: 'sending' } }).exec();
      for (const doc of interrupted) {
        if (stopped) return;
        // Decide on the latest revision inside the write queue: the send may have
        // finished, or still be under way from an earlier mount, since the query ran.
        // v2 is at-least-once; a send cut off by a reload is posted again.
        await doc.incrementalModify(latest =>
          latest.status === 'sending' && !inFlight.has(prefix + latest.id) ? { ...latest, status: 'queued' } : latest);
      }
    })().catch(cause => { if (!collection.closed) console.error(cause); }).then(() => { ready = true; return tick(); });
    return () => {
      stopped = true;
      queueChanges.unsubscribe();
      orderChanges.unsubscribe();
      window.removeEventListener('online', online);
      clearInterval(interval);
    };
  }, [collection, mailer, orders, now, sleep]);
}
