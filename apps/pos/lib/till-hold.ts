let count = 0;

/** Keeps the till in this tab while a write is on its way; the hand-over waits for the returned release. */
export function holdTill(): () => void {
  let held = true;
  count += 1;
  return () => {
    if (held) count -= 1;
    held = false;
  };
}

export const isTillHeld = (): boolean => count > 0;
