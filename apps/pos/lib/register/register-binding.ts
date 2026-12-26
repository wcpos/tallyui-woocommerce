// Which of the store's registers this till uses (v2 binds the only register without asking and offers a picker for several).
import type { RegisterInfo } from '@tallyui/core';
import { readFresh, type ClosureCollection, type RegisterSessionCollection } from '@tallyui/pos';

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
  const listed = registers.find(register => register.id === bound?.id) ?? (registers.length === 1 ? registers[0] : null);
  if (!listed) return 'choose';
  return listed.id === bound?.id && listed.name === bound.name ? 'keep' : { bind: { id: listed.id, name: listed.name } };
}

/** The register of the newest unfinished session that is not at one of `registerIds`. A closed session with no closure
 *  is unfinished too: its close still has to be written. */
export async function unfinishedOutside(
  sessions: RegisterSessionCollection, closures: ClosureCollection, registerIds: readonly string[],
): Promise<string | null> {
  const outside = (await readFresh(sessions, { selector: {} })).filter(row => !registerIds.includes(row.register_id));
  if (outside.length === 0) return null;
  const written = new Set((await readFresh(closures, { selector: {} })).map(row => row.session_id));
  const unfinished = outside.filter(row => row.status !== 'closed' || !written.has(row.id))
    .sort((a, b) => b.opened_at_gmt.localeCompare(a.opened_at_gmt));
  return unfinished[0]?.register_id ?? null;
}
