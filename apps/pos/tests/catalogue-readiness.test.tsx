import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';
import { useSession } from '../lib/auth/session-context';
import { CatalogueProvider, NO_CATALOGUE, useCatalogue } from '../lib/catalogue/catalogue-context';

const mocks = vi.hoisted(() => {
  const signedIn = (id: number, home = 'https://shop.test', accessToken = 'access') => ({ site: { home }, tokens: { accessToken, user: { id } } });
  return { startCatalogue: vi.fn(), signedIn, session: signedIn(2) as ReturnType<typeof signedIn> | null };
});
vi.mock('../lib/catalogue/start-catalogue', () => ({ startCatalogue: mocks.startCatalogue }));
vi.mock('../lib/auth/session-context', () => ({
  useSession: () => ({ ready: true, hold: vi.fn(), session: mocks.session }),
}));

afterEach(() => { cleanup(); mocks.startCatalogue.mockReset(); mocks.session = mocks.signedIn(2); });

function Status() {
  const { status, productsLoaded, productsDownloaded } = useCatalogue();
  return <><span data-testid="status">{status}</span><span data-testid="loaded">{String(productsLoaded)}</span><span data-testid="downloaded">{String(productsDownloaded)}</span></>;
}

test('R6: status goes ready, syncing, ready around a products Clear and Refresh', async () => {
  const productsReady$ = new BehaviorSubject(false);
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: of([]) }) } },
    cashier$: of(), notice$: of(undefined), productsReady$, productsDownloaded$: of(false), stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  render(<CatalogueProvider><Status /></CatalogueProvider>);
  const status = () => screen.getByTestId('status').textContent;
  await waitFor(() => expect(status()).toBe('syncing'));
  act(() => productsReady$.next(true));
  expect(status()).toBe('ready');
  act(() => productsReady$.next(false));
  expect(status()).toBe('syncing');
  act(() => productsReady$.next(true));
  expect(status()).toBe('ready');
});

/** A started catalogue at ready, its products not read yet; the test drives what it stores and says. */
async function startedCatalogue(downloaded: boolean) {
  const productsReady$ = new BehaviorSubject(true);
  const productsDownloaded$ = new BehaviorSubject(downloaded);
  const stored$ = new Subject<{ toJSON(): object }[]>();
  mocks.startCatalogue.mockResolvedValue({
    db: { products: { find: () => ({ $: stored$ }) } },
    cashier$: of(), notice$: of(undefined), productsReady$, productsDownloaded$, stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  });
  render(<CatalogueProvider><Status /></CatalogueProvider>);
  await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'));
  return { productsReady$, productsDownloaded$, stored$, loaded: () => screen.getByTestId('loaded').textContent };
}
const tea = { toJSON: () => ({ id: 1, name: 'Tea' }) };

test('the products count as loaded once read, and some are stored or their download has ended', async () => {
  const { productsDownloaded$, stored$, loaded } = await startedCatalogue(true);
  // The download ended before the stored products were read.
  expect(loaded()).toBe('false');
  act(() => { productsDownloaded$.next(false); stored$.next([]); });
  expect(loaded()).toBe('false');
  act(() => stored$.next([tea]));
  expect(loaded()).toBe('true');
  // Some are stored, but the download has not ended.
  expect(screen.getByTestId('downloaded').textContent).toBe('false');
  // A Clear and Refresh empties them.
  act(() => stored$.next([]));
  expect(loaded()).toBe('false');
  // A store without products: the end of the download speaks last, then the query.
  act(() => productsDownloaded$.next(true));
  expect(loaded()).toBe('true');
  expect(screen.getByTestId('downloaded').textContent).toBe('true');
  act(() => stored$.next([]));
  expect(loaded()).toBe('true');
});

test('T4: with no product in the store, a Clear and Refresh of the coupons alone leaves the products loaded throughout', async () => {
  const { productsReady$, stored$, loaded } = await startedCatalogue(true);
  act(() => stored$.next([]));
  expect(loaded()).toBe('true');
  act(() => productsReady$.next(false));
  expect(screen.getByTestId('status').textContent).toBe('syncing');
  expect(loaded()).toBe('true');
  act(() => productsReady$.next(true));
  expect(loaded()).toBe('true');
});

test('T5: a Clear and Refresh of the products leaves them not loaded until their new download ends', async () => {
  const { productsReady$, productsDownloaded$, stored$, loaded } = await startedCatalogue(true);
  act(() => stored$.next([tea]));
  expect(loaded()).toBe('true');
  act(() => { productsReady$.next(false); productsDownloaded$.next(false); });
  // The till still holds the old products.
  expect(loaded()).toBe('true');
  act(() => stored$.next([]));
  expect(loaded()).toBe('false');
  // Ready alone does not load them.
  act(() => productsReady$.next(true));
  expect(loaded()).toBe('false');
  act(() => productsDownloaded$.next(true));
  expect(loaded()).toBe('true');
});

test('the context follows cashier$ on the same catalogue object', async () => {
  const cashier$ = new BehaviorSubject({ known: true, granted: ['a'] });
  const catalogue = {
    db: { products: { find: () => ({ $: of([]) }) } }, cashier$,
    notice$: of(undefined), productsReady$: of(true), productsDownloaded$: of(true), stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
  };
  mocks.startCatalogue.mockResolvedValue(catalogue);
  let context!: ReturnType<typeof useCatalogue>;
  function Probe() { context = useCatalogue(); return null; }
  render(<CatalogueProvider><Probe /></CatalogueProvider>);
  await waitFor(() => expect(context.cashier).toEqual({ known: true, granted: ['a'] }));
  act(() => cashier$.next({ known: true, granted: ['b'] }));
  expect(context.cashier).toEqual({ known: true, granted: ['b'] });
  expect(context.catalogue).toBe(catalogue);
});

type Value = ReturnType<typeof useCatalogue>;
const NOTHING = { catalogue: null, products: [], productsLoaded: false, status: 'idle' };
const running = () => new Promise(() => {});

/** A catalogue at ready, with permissions and a notice of its own. */
const readyCatalogue = (name: string) => ({
  db: { products: { find: () => ({ $: of([]) }) } }, cashier$: of({ known: true, granted: [name] }), notice$: of({ code: 'failed', message: name }),
  productsReady$: of(true), productsDownloaded$: of(true), stop: vi.fn(async () => {}), setAccessToken: vi.fn(),
});

/** Draws the provider for cashier 2; `change` gives it another session and returns every value drawn for that one so far. */
async function drawEverySession() {
  const drawings: { session: unknown; value: Value }[] = [];
  function Probe() {
    drawings.push({ session: useSession().session, value: useCatalogue() });
    return null;
  }
  const { rerender } = render(<CatalogueProvider><Probe /></CatalogueProvider>);
  await act(async () => {});
  return {
    last: () => drawings.at(-1)!.value,
    change: async (session: typeof mocks.session): Promise<Value[]> => {
      mocks.session = session;
      await act(async () => { rerender(<CatalogueProvider><Probe /></CatalogueProvider>); });
      return drawings.filter(drawing => drawing.session === session).map(({ value }) => value);
    },
  };
}

test.each([
  { row: 'C-1: another cashier', next: mocks.signedIn(3) },
  { row: 'C-2: the same user id at another store', next: mocks.signedIn(2, 'https://other.test') },
])('$row is never drawn with the catalogue, permissions or notice of the one before', async ({ next }) => {
  const first = readyCatalogue('first');
  mocks.startCatalogue.mockResolvedValueOnce(first).mockImplementation(running);
  const { last, change } = await drawEverySession();
  expect(last()).toMatchObject({ catalogue: first, cashier: { granted: ['first'] }, notice: { message: 'first' }, status: 'ready' });
  const values = await change(next);
  expect(values[0]).toStrictEqual(NOTHING);
  expect(values[0]).not.toBe(NO_CATALOGUE);
  expect(values.filter(({ catalogue, cashier, notice }) => catalogue || cashier || notice)).toEqual([]);
  expect(last().status).toBe('starting');
  expect(first.stop).toHaveBeenCalledTimes(1);
});

test('C-3: no drawing after the session ended has the catalogue', async () => {
  const first = readyCatalogue('first');
  mocks.startCatalogue.mockResolvedValue(first);
  const { last, change } = await drawEverySession();
  expect(last().catalogue).toBe(first);
  const values = await change(null);
  expect(values.length).toBeGreaterThan(0);
  values.forEach(value => expect(value).toStrictEqual(NOTHING));
  expect(first.stop).toHaveBeenCalledTimes(1);
});

test('C-4: a new token of the same cashier keeps the catalogue in every drawing', async () => {
  const first = readyCatalogue('first');
  mocks.startCatalogue.mockResolvedValue(first);
  const { change } = await drawEverySession();
  const values = await change(mocks.signedIn(2, undefined, 'renewed'));
  expect(values.length).toBeGreaterThan(0);
  values.forEach(value => expect(value).toMatchObject({ catalogue: first, status: 'ready' }));
  expect(first.setAccessToken).toHaveBeenCalledWith('renewed');
  expect(mocks.startCatalogue).toHaveBeenCalledTimes(1);
});

test('C-5: the failed start of one cashier is never drawn for the next', async () => {
  mocks.startCatalogue.mockRejectedValueOnce(new Error('No answer')).mockImplementation(running);
  const { last, change } = await drawEverySession();
  expect(last()).toMatchObject({ status: 'error', error: 'No answer', retry: expect.any(Function) });
  const values = await change(mocks.signedIn(3));
  expect(values.map(({ status }) => status)).toEqual(['idle', 'starting']);
  expect(values.filter(({ error, retry }) => error || retry)).toEqual([]);
});

test('C-6: a cashier who comes back is drawn with their second start only', async () => {
  const [first, other, second] = ['first', 'other', 'second'].map(readyCatalogue);
  mocks.startCatalogue.mockResolvedValueOnce(first).mockResolvedValueOnce(other).mockResolvedValueOnce(second);
  const { last, change } = await drawEverySession();
  const [emptyForOther] = await change(mocks.signedIn(3));
  expect(last().catalogue).toBe(other);
  const values = await change(mocks.signedIn(2));
  expect(values[0]).toBe(emptyForOther);
  expect(values.filter(({ catalogue }) => catalogue && catalogue !== second as unknown)).toEqual([]);
  expect(last()).toMatchObject({ catalogue: second, cashier: { granted: ['second'] }, status: 'ready' });
  expect([first, other, second].map(({ stop }) => stop.mock.calls.length)).toEqual([1, 1, 0]);
});

test('C-7: a cashier whose user id is not a number is drawn with their own catalogue', async () => {
  const first = readyCatalogue('first');
  mocks.session = mocks.signedIn(NaN);
  mocks.startCatalogue.mockResolvedValue(first);
  const { last } = await drawEverySession();
  expect(last()).toMatchObject({ catalogue: first, cashier: { granted: ['first'] }, status: 'ready' });
  expect(mocks.startCatalogue).toHaveBeenCalledTimes(1);
});
