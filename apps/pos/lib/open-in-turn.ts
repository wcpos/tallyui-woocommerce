/** An earlier database that is still open after this long will not close: the next one then tries anyway. */
export const OPEN_WAIT_LIMIT_MS = 20_000;

// Per name, resolves when the latest opening of that name is over: closed, or never opened.
const overByName = new Map<string, Promise<void>>();

/** Opens a database once the earlier one of this name has closed: in production RxDB refuses a second one until then (DB8). */
export async function openInTurn<D extends { close(): Promise<unknown> }>(
  name: string, open: () => Promise<D>,
): Promise<{ db: D; close(): Promise<void> }> {
  const previous = overByName.get(name);
  let end!: () => void;
  // In the map before the wait, so a third call waits for this one.
  overByName.set(name, new Promise<void>(resolve => { end = resolve; }));
  if (previous) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([previous, new Promise<void>(resolve => { timer = setTimeout(resolve, OPEN_WAIT_LIMIT_MS); })]);
    clearTimeout(timer);
  }
  try {
    const db = await open();
    let closing: Promise<void> | undefined;
    return { db, close: () => closing ??= (async () => { try { await db.close(); } finally { end(); } })() };
  } catch (error) {
    end();
    throw error;
  }
}
