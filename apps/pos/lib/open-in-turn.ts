/** An earlier database that is still open after this long will not close: the next one then tries anyway. */
export const OPEN_WAIT_LIMIT_MS = 20_000;

// Per name, resolves when every opening of that name so far is over: closed, or never opened.
const overByName = new Map<string, Promise<void>>();

/** Opens a database once the earlier one of this name has closed: in production RxDB refuses a second one until then (DB8). */
export async function openInTurn<D extends { close(): Promise<unknown> }>(
  name: string, open: () => Promise<D>, limitMs = OPEN_WAIT_LIMIT_MS,
): Promise<{ db: D; close(): Promise<void> }> {
  const previous = overByName.get(name);
  let end!: () => void;
  const own = new Promise<void>(resolve => { end = resolve; });
  // In the map before the wait, so a third call waits for this one, and for the earlier ones if this one stops waiting.
  overByName.set(name, previous ? previous.then(() => own) : own);
  if (previous) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([previous, new Promise<void>(resolve => { timer = setTimeout(resolve, limitMs); })]);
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
