import { useCallback, useEffect, useRef, useState } from 'react';
import type { RxCollection, RxDatabase } from 'rxdb';
import type { TenderCorrectionOutcome, TenderCorrectionRequest } from '@tallyui/core';
import { addPosRefundCollection, outboxLogger, PosRefundOpenClosedError, type PosOrder, type PosRefundCollection, type TenderCorrectionDeps, type TillSession } from '@tallyui/pos';

/** Asks the open store to record a payment under another method. */
export type CorrectTender = (request: TenderCorrectionRequest) => Promise<TenderCorrectionOutcome>;
type TillReader = () => TillSession | undefined;

/**
 * What changing the payment method of a finished sale needs at the open store: its refunds, opened late and apart from
 * the order store, so no sale waits for them, and this till's register, read through `bindTill`. `offer` and `ready`
 * are of this render, and say the same.
 */
export function useTenderCorrection({ orders, listed, correct }: {
  orders: RxCollection<PosOrder> | null;
  /** The store lists `tenderCorrection`. */
  listed: boolean;
  correct: CorrectTender | undefined;
}) {
  const [refunds, setRefunds] = useState<PosRefundCollection | null>(null);
  const till = useRef<TillReader | null>(null);
  const bindTill = useCallback((read: TillReader | null) => { till.current = read; }, []);
  const database = orders?.database ?? null;
  const latestDatabase = useRef(database);
  latestDatabase.current = database;
  // One database takes the collection once, whatever came of it: a store that failed is asked again when it opens anew.
  const asked = useRef(new WeakSet<RxDatabase>());
  const wanted = listed && !!correct;
  useEffect(() => {
    if (!wanted || !database || asked.current.has(database)) return;
    asked.current.add(database);
    addPosRefundCollection(database).then(opened => {
      if (latestDatabase.current === database) setRefunds(opened);
    }, (error: unknown) => {
      if (error instanceof PosRefundOpenClosedError) return;
      // The name carries RxDB's code; its message can quote a stored refund.
      outboxLogger.warn('Refunds could not open, so no payment method can be changed', { error: error instanceof Error ? error.name : 'unknown' });
    });
  }, [wanted, database]);

  const open = refunds && refunds.database === database ? refunds : null;
  const offer = (): Pick<TenderCorrectionDeps, 'correct' | 'refunds' | 'till'> | undefined =>
    listed && correct && open ? { correct, refunds: open, till: () => till.current?.() } : undefined;
  return { offer, ready: wanted && !!open, bindTill };
}
