/** Why the till stays in this tab. The first one that is held is the one that counts. */
const REASONS = ['payment', 'reset', 'write'] as const;
export type HoldReason = (typeof REASONS)[number];
const counts: Record<HoldReason, number> = { payment: 0, reset: 0, write: 0 };
let paymentChanged = () => {};
/** Tells its one listener each time a payment hold begins or ends. A later call replaces the listener. */
export const onPaymentHold = (changed: () => void) => { paymentChanged = changed; };

/** Keeps the till in this tab until the returned release is called; the hand-over waits for it. */
export function holdTill(reason: HoldReason): () => void {
  let held = true;
  counts[reason] += 1;
  if (reason === 'payment') paymentChanged();
  return () => {
    if (!held) return;
    held = false;
    counts[reason] -= 1;
    if (reason === 'payment') paymentChanged();
  };
}

export const heldFor = (): HoldReason | undefined => REASONS.find(reason => counts[reason] > 0);
