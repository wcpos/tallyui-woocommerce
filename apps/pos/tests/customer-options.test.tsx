import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { CustomerSource } from '../lib/customers/customer-source';
import { customerOptionPages, useCustomerOptions } from '../lib/customers/use-customer-options';
import { dismissToast, getToasts } from '../lib/toast/toast';

afterEach(() => { cleanup(); act(() => dismissToast()); });

type Load = ReturnType<typeof customerOptionPages>;
const ada = { value: '7', label: 'Ada Lovelace' };
const grace = { value: '8', label: 'Grace Hopper' };
const first = { options: [ada], more: true };
const last = { options: [grace], more: false };
const offline = new Error('offline');

test('O-1: the first end request starts the default list once, even with repeated calls during loading', async () => {
  const load = vi.fn<Load>().mockResolvedValue(first);
  const { result } = renderHook(() => useCustomerOptions(load));
  expect(load).not.toHaveBeenCalled();
  await act(async () => {
    result.current.more();
    expect(load.mock.calls).toEqual([['', 1]]);
    result.current.more();
    result.current.more();
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(result.current.options).toEqual([ada]);
});

test('O-2: a second page appends only new ids and the last page stops requests', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockResolvedValueOnce({ options: [ada, grace], more: false });
  const { result } = renderHook(() => useCustomerOptions((query, page) => load(query, page)));
  await act(async () => result.current.more());
  await act(async () => result.current.more());
  await act(async () => result.current.more());
  expect(load.mock.calls).toEqual([['', 1], ['', 2]]);
  expect(result.current.options).toEqual([ada, grace]);
});

test('O-3: an older answer cannot replace the results of a newer search', async () => {
  let finish!: (page: typeof first) => void;
  const load = vi.fn<Load>().mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  act(() => result.current.search('ada'));
  await act(async () => result.current.search('grace'));
  expect(result.current.options).toEqual([grace]);
  await act(async () => finish(first));
  expect(result.current.options).toEqual([grace]);
});

test('O-4: a failed first page clears rows and retries on reopening or Try again only for the current query', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockRejectedValue(offline);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.more());
  await act(async () => {
    result.current.search('grace');
    expect(result.current.options).toEqual([ada]);
  });
  expect(result.current.options).toEqual([]);
  expect(getToasts()).toMatchObject([{ id: 'orders-customers-failed', type: 'error',
    title: "Could not reach the store's customers: offline", action: { label: 'Try again' } }]);
  await act(async () => result.current.more());
  expect(load.mock.calls).toEqual([['', 1], ['grace', 1], ['grace', 1]]);
  await act(async () => getToasts()[0].action!.onPress());
  expect(load).toHaveBeenCalledTimes(4);
  expect(load).toHaveBeenLastCalledWith('grace', 1);
  const retry = getToasts()[0].action!.onPress;
  await act(async () => result.current.search('ada'));
  await act(async () => retry());
  expect(load).toHaveBeenCalledTimes(5);
  expect(load).toHaveBeenLastCalledWith('ada', 1);
});

test('O-5: a failed second page keeps rows and only Try again requests that page', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockRejectedValueOnce(offline).mockResolvedValueOnce(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.search('ad'));
  await act(async () => result.current.more());
  expect(result.current.options).toEqual([ada]);
  await act(async () => result.current.more());
  expect(load.mock.calls).toEqual([['ad', 1], ['ad', 2]]);
  expect(getToasts()[0].action!.label).toBe('Try again');
  await act(async () => getToasts()[0].action!.onPress());
  expect(load.mock.calls).toEqual([['ad', 1], ['ad', 2], ['ad', 2]]);
  expect(result.current.options).toEqual([ada, grace]);
});

test('O-6: the kept customer leads until present in the pages, then appears once in page order', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const { result } = renderHook(() => useCustomerOptions(load, grace.value));
  act(() => result.current.keep(grace));
  await act(async () => result.current.more());
  expect(result.current.options).toEqual([grace, ada]);
  await act(async () => result.current.more());
  expect(result.current.options).toEqual([ada, grace]);
});

test('O-7: a failure after unmount shows no toast', async () => {
  let fail!: (cause: Error) => void;
  const load = vi.fn<Load>().mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  const { result, unmount } = renderHook(() => useCustomerOptions(load));
  act(() => result.current.more());
  expect(load).toHaveBeenCalledWith('', 1);
  unmount();
  await act(async () => fail(offline));
  expect(getToasts()).toEqual([]);
});

test('O-8: search supplies page one and distinct emails, page size, paging support and totals govern more', async () => {
  const customers = Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: i === 1 ? 'ada@example.org' : 'Ada',
    email: i < 2 ? 'ada@example.org' : '' }));
  const search = vi.fn<CustomerSource['search']>().mockResolvedValue(customers);
  const searchPage = vi.fn<NonNullable<CustomerSource['searchPage']>>().mockResolvedValueOnce({ customers, total: 40 })
    .mockResolvedValueOnce({ customers, total: 41 }).mockResolvedValueOnce({ customers });
  const source = { search, create: vi.fn() };
  const load = customerOptionPages({ ...source, searchPage });
  const page = await load('ad', 1);
  expect(search.mock.calls).toEqual([['ad']]);
  expect(searchPage).not.toHaveBeenCalled();
  expect(page.more).toBe(true);
  expect(page.options.slice(0, 3)).toStrictEqual([
    { value: '0', label: 'Ada', secondaryLabel: 'ada@example.org' },
    { value: '1', label: 'ada@example.org' }, { value: '2', label: 'Ada' },
  ]);
  expect((await load('ad', 2)).more).toBe(false);
  expect((await load('ad', 2)).more).toBe(true);
  expect((await load('ad', 2)).more).toBe(true);
  expect(searchPage.mock.calls).toEqual([['ad', 2], ['ad', 2], ['ad', 2]]);
  expect(search).toHaveBeenCalledTimes(1);
  expect((await customerOptionPages(source)('ad', 1)).more).toBe(false);
  search.mockResolvedValueOnce(customers.slice(1));
  expect((await load('ad', 1)).more).toBe(false);
});

test('O-9: one letter returns to the default list and repeating a trimmed query asks once', async () => {
  const load = vi.fn<Load>().mockResolvedValue(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.search(' ada '));
  await act(async () => result.current.search('ada'));
  await act(async () => result.current.search(' a '));
  await act(async () => result.current.search(''));
  expect(load.mock.calls).toEqual([['ada', 1], ['', 1]]);
});

test('O-10: the kept customer is offered only while it is the chosen one', async () => {
  const load = vi.fn<Load>().mockResolvedValue(first);
  const { result, rerender } = renderHook(({ chosen }) => useCustomerOptions(load, chosen), {
    initialProps: { chosen: grace.value as string | undefined },
  });
  act(() => result.current.keep(grace));
  await act(async () => result.current.more());
  expect(result.current.options).toEqual([grace, ada]);
  rerender({ chosen: undefined });
  expect(result.current.options).toEqual([ada]);
  rerender({ chosen: '0' });
  expect(result.current.options).toEqual([ada]);
});

test('O-11: a new search replaces the rows of the search before it', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.search('ada'));
  expect(result.current.options).toEqual([ada]);
  await act(async () => result.current.search('grace'));
  expect(result.current.options).toEqual([grace]);
});

test('O-12: reset forgets a search without asking, and the next read is the default list', async () => {
  const load = vi.fn<Load>().mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.search('ada'));
  expect(result.current.options).toEqual([ada]);
  act(() => result.current.reset());
  expect(result.current.options).toEqual([]);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => result.current.more());
  expect(load).toHaveBeenLastCalledWith('', 1);
  expect(result.current.options).toEqual([grace]);
});

test('O-13: reset keeps a default list that was read', async () => {
  const load = vi.fn<Load>().mockResolvedValue(last);
  const { result } = renderHook(() => useCustomerOptions(load));
  await act(async () => result.current.more());
  expect(result.current.options).toEqual([grace]);
  act(() => result.current.reset());
  expect(result.current.options).toEqual([grace]);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => result.current.more());
  expect(load).toHaveBeenCalledTimes(1);
});

test('O-14: an answer to a forgotten search is dropped', async () => {
  let finish!: (page: typeof first) => void;
  const load = vi.fn<Load>().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(() => useCustomerOptions(load));
  act(() => result.current.search('ada'));
  act(() => result.current.reset());
  await act(async () => finish(first));
  expect(result.current.options).toEqual([]);
});
