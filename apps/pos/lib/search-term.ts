import { useEffect, useState } from 'react';
import { useAreaState } from './area-memory';

// The area screens' search box: what is typed shows at once, and the search runs after the last keystroke,
// v2's QuerySearchInput debounce (packages/core/src/screens/main/components/query-search-input.tsx:33).
export const SEARCH_DEBOUNCE_MS = 250;

export interface SearchTerm {
  /** What the search box shows. */
  term: string;
  /** The trimmed term once typing has paused; what the screen searches for. */
  query: string;
  /** Typing: the box updates now, the query after the pause. */
  type(term: string): void;
  /** Clear or scan: the box and the query update together, with no wait. */
  set(term: string): void;
}

/** With an `area` the term is still there when the cashier comes back to it. */
export function useSearchTerm(area?: string): SearchTerm {
  const [term, setTerm] = useAreaState(area && `${area}-search`, '');
  const [query, setQuery] = useState(() => term.trim());

  useEffect(() => {
    const timer = setTimeout(() => setQuery(term.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term]);

  const type = setTerm;
  const set = (value: string) => { setTerm(value); setQuery(value.trim()); };
  return { term, query, type, set };
}
