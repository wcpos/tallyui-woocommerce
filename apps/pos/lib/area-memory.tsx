import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { Dispatch, JSX, ReactNode, SetStateAction } from 'react';
import { useSession } from './auth/session-context';
import { databaseName } from './catalogue/start-catalogue';

// v2 keeps its area screens mounted; ours unmount, so this holds their search and filters, in memory only, for one cashier of one store.
const AreaMemoryContext = createContext<Map<string, unknown> | undefined>(undefined);

export function AreaMemoryProvider({ children }: { children: ReactNode }): JSX.Element {
  const { session } = useSession();
  const owner = session ? databaseName(session) : undefined;
  const memory = useMemo(() => owner === undefined ? undefined : new Map<string, unknown>(), [owner]);
  return <AreaMemoryContext.Provider value={memory}>{children}</AreaMemoryContext.Provider>;
}

/** `useState` whose value is still there when the screen comes back; a plain one without a provider, a cashier or a key. */
export function useAreaState<T>(key: string | undefined, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const current = useContext(AreaMemoryContext);
  // The first render's map for good: a screen still on the page after a cashier change must not write into the next one's.
  const [memory] = useState(current);
  const [value, setValue] = useState<T>(() => key !== undefined && memory?.has(key) ? memory.get(key) as T : initial);
  useLayoutEffect(() => { if (key !== undefined) memory?.set(key, value); }, [memory, key, value]);
  return [value, setValue];
}
