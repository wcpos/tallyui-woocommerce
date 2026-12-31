/** After this long the next one gives up: RxDB's refusal (DB8) would free the name while the earlier database is still open. */
export const OPEN_WAIT_LIMIT_MS = 20_000;

// Per name, resolves when every opening of that name so far is over: closed, or never opened.
const overByName = new Map<string, Promise<void>>();

/** Opens a database once the earlier one of this name has closed: in production RxDB refuses a second one until then (DB8). */
export async function openInTurn<D extends { close(): Promise<unknown> }>(
  name: string, open: () => Promise<D>, limitMs: number | null = OPEN_WAIT_LIMIT_MS,
): Promise<{ db: D; close(): Promise<void> }> {
  const previous = overByName.get(name);
  let end!: () => void;
  const own = new Promise<void>(resolve => { end = resolve; });
  // In the map before the wait, so a third call waits for this one, and for the earlier ones if this one stops waiting.
  overByName.set(name, previous ? previous.then(() => own) : own);
  if (limitMs === null) await previous;
  else if (previous) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ranOut = await Promise.race([previous, new Promise<true>(resolve => { timer = setTimeout(() => resolve(true), limitMs); })]);
    clearTimeout(timer);
    if (ranOut) {
      end();
      throw new Error("The till's earlier data is still being closed. Reload this page.");
    }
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
