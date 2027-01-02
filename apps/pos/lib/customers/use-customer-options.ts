import { useLayoutEffect, useRef, useState } from 'react';
import { useAreaState } from '../area-memory';
import { toast } from '../toast/toast';
import { customerErrorMessage } from './customer-error';
import { CUSTOMERS_PAGE_SIZE, type CustomerSource } from './customer-source';

export type CustomerOption = { value: string; label: string; secondaryLabel?: string };
type Pages = { query: string; read: number; next: 'ready' | 'loading' | 'failed' | 'none' };

export function customerOptionPages(source: CustomerSource) {
  return async (query: string, page: number): Promise<{ options: CustomerOption[]; more: boolean }> => {
    const { customers, total = Infinity } = page === 1 ? { customers: await source.search(query) } : await source.searchPage!(query, page);
    const options = customers.map(({ id, name, email }) => ({
      value: id, label: name, ...(email && email !== name ? { secondaryLabel: email } : {}),
    }));
    return { options, more: !!source.searchPage && customers.length >= CUSTOMERS_PAGE_SIZE && page * CUSTOMERS_PAGE_SIZE < total };
  };
}

export function useCustomerOptions(load?: ReturnType<typeof customerOptionPages>, chosen?: string) {
  const [rows, setRows] = useState<CustomerOption[]>([]);
  const [kept, keep] = useAreaState<CustomerOption | undefined>('orders-customer', undefined);
  const pages = useRef<Pages | null>(null);
  useLayoutEffect(() => {
    pages.current = { query: '', read: 0, next: 'ready' };
    return () => { pages.current = null; };
  }, []);

  async function read(mine: Pages) {
    if (!load) return;
    const page = mine.read + 1;
    mine.next = 'loading';
    try {
      const { options, more } = await load(mine.query, page);
      if (mine !== pages.current) return;
      mine.read = page;
      mine.next = more ? 'ready' : 'none';
      setRows(old => [...new Map((page === 1 ? options : [...old, ...options]).map(o => [o.value, o])).values()]);
    } catch (cause) {
      if (mine !== pages.current) return;
      mine.next = 'failed';
      if (page === 1) setRows([]);
      toast({ id: 'orders-customers-failed', type: 'error', title: customerErrorMessage(cause, 'search'),
        action: { label: 'Try again', onPress() {
          if (mine === pages.current && mine.next === 'failed' && mine.read + 1 === page) void read(mine);
        } } });
    }
  }

  function search(text: string) {
    const trimmed = text.trim();
    const query = trimmed.length < 2 ? '' : trimmed;
    if (pages.current?.query === query && pages.current.next !== 'failed') return;
    pages.current = { query, read: 0, next: 'ready' };
    void read(pages.current);
  }
  function more() {
    const mine = pages.current;
    if (mine?.next === 'ready' || (mine?.next === 'failed' && !mine.read)) void read(mine);
  }
  function reset() {
    if (!pages.current || pages.current.query === '') return;
    pages.current = { query: '', read: 0, next: 'ready' };
    setRows([]);
  }
  const options = kept && kept.value === chosen && !rows.some(o => o.value === kept.value) ? [kept, ...rows] : rows;
  return { options, search, more, keep, reset };
}
