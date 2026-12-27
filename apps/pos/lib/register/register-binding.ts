// Which of the store's registers this till uses (v2 binds the only register without asking and offers a picker for several).
import type { RegisterInfo } from '@tallyui/core';
import { readFresh, readRegister, type ClosureCollection, type RegisterSessionCollection } from '@tallyui/pos';

export type BindingChoice = { bind: { id: string; name: string } } | 'keep' | 'choose';

/** First match wins. A register with an unfinished session keeps the till: its counted cash is reached only from there. */
export function chooseRegister({ bound, registers, unfinished }: {
  bound: { id: string; name: string } | null;
  registers: readonly RegisterInfo[];
  /** A register that is not in `registers` and has an unfinished session on this device. */
  unfinished: { id: string; name: string } | null;
}): BindingChoice {
  if (unfinished) return unfinished.id === bound?.id ? 'keep' : { bind: unfinished };
  if (registers.length === 0) return 'keep';
  // A register in another currency is never bound for being the only one. A till already bound to one keeps it: the
  // library refuses its next opening, and a session still open there is closed there.
  const only = registers.length === 1 && registers[0].currencyMismatch !== 'other' ? registers[0] : null;
  const listed = registers.find(register => register.id === bound?.id) ?? only;
  if (!listed) return 'choose';
  return listed.id === bound?.id && listed.name === bound.name ? 'keep' : { bind: { id: listed.id, name: listed.name } };
}

/** Another till took the session over, or the cashier chose another register: the library never goes on with it here. */
const OVER: readonly string[] = ['superseded', 'abandoned'];

/** The register of the newest unfinished session that is not at one of `registerIds`. A closed session with no closure
 *  is unfinished too: its close still has to be written. An unfinished session at the bound register comes first: the
 *  answer is then `boundId`, or null when the store lists it. A session whose closure is written but still reserved in the
 *  register document, not applied, is unfinished as well, whatever its status: its totals still have to be added.
 *  Without one, a session that is `OVER` is finished. A status this build does not know is unfinished. */
export async function unfinishedOutside(
  sessions: RegisterSessionCollection, closures: ClosureCollection, storeKey: string, registerIds: readonly string[], boundId: string | null,
): Promise<string | null> {
  const isOutside = (row: { register_id: string }) => !registerIds.includes(row.register_id);
  const rows = await readFresh(sessions, { selector: {} });
  if (!rows.some(isOutside)) return null;
  const written = new Set((await readFresh(closures, { selector: {} })).map(row => row.session_id));
  const buckets = Object.values((await readRegister(sessions))?.stores[storeKey]?.registers ?? {});
  const reserved = new Set(buckets.flatMap(({ closure_reservation: held }) => held && !held.applied ? [held.row.session_id] : []));
  const unfinished = rows.filter(row => reserved.has(row.id) || (!OVER.includes(row.status) && (row.status !== 'closed' || !written.has(row.id))))
    .sort((a, b) => b.opened_at_gmt.localeCompare(a.opened_at_gmt));
  const first = unfinished.find(row => row.register_id === boundId) ?? unfinished.find(isOutside);
  return first && isOutside(first) ? first.register_id : null;
}
