import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SyncContext } from '@tallyui/core';
import type { CashierCapabilities } from '../lib/auth/capabilities';
import type { Session } from '../lib/auth/session';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { useStockEdit, VARIATION_PULL_AGAIN_MS } from '../lib/products/use-stock-edit';

const PRODUCTS = ['edit_products', 'edit_others_products', 'edit_published_products'];
const ALL = ['edit_woocommerce_pos_stock', ...PRODUCTS, 'edit_product'];
const HINT = "You don't have permission to edit products. An administrator can grant it in WP Admin > POS > Settings > Access.";
const product = { id: 80 }, variation = { id: 104, variationOf: 102 };
const snapshot = { stockOnHand: { quantity: 10 }, manageStock: { value: 'on' } };

const session = (accessToken = 'first', id = 3): Session => ({
  site: { name: 'Shop', home: 'https://shop.example', wpApiUrl: '', wcposApiUrl: 'https://shop.example/wp-json/wcpos/v2/', authUrl: '' },
  tokens: { accessToken, refreshToken: 'r', expiresAt: 0, user: { id, uuid: 'u', displayName: 'Ada' } },
});

function stub(cashier: CashierCapabilities = { known: true, granted: ALL }) {
  const headers: unknown[] = [];
  const productEdit = {
    read: vi.fn(async (context: SyncContext) => { headers.push(context.headers); return snapshot; }),
    update: vi.fn(async (_context: SyncContext): Promise<unknown> => ({ status: 'saved', snapshot: { ...snapshot, stockOnHand: { quantity: 7 } } })),
  };
  const catalogue = {
    cashier, replication: { reSync: vi.fn() },
    connector: { id: 'woocommerce', auth: { getHeaders: ({ token }: { token: string }) => ({ Authorization: token }) }, productEdit },
  };
  return { headers, productEdit, catalogue, asCatalogue: catalogue as unknown as Catalogue };
}

const mount = (catalogue: Catalogue | null, first: Session | null = session()) =>
  renderHook(({ session }) => useStockEdit(catalogue, session), { initialProps: { session: first } });
type Hook = ReturnType<typeof mount>['result'];

/** Reads the record as the cell's focus does, then sends 7 as its blur does. */
async function save(result: Hook, doc: unknown) {
  const target = result.current.edit!.targetOf(doc)!;
  await act(async () => result.current.edit!.open(target, 'stockOnHand'));
  await act(async () => result.current.edit!.commit(target, 'stockOnHand', 7));
  return target;
}

/** Holds the store's answer to an update back until the returned function is called. */
function holdUpdate({ productEdit }: ReturnType<typeof stub>) {
  let answer!: (result: unknown) => void;
  productEdit.update.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  return () => act(async () => answer({ status: 'saved', snapshot }));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const known = (...granted: string[]): CashierCapabilities => ({ known: true, granted, registry: true });
test.each([
  { name: 'every permission', cashier: known(...ALL), edits: true, variations: true, hints: [undefined, undefined] },
  { name: 'no edit_product', cashier: known('edit_woocommerce_pos_stock', ...PRODUCTS), edits: true, variations: false, hints: [undefined, HINT] },
  { name: 'no edit_others_products', cashier: known(...ALL.filter(c => c !== 'edit_others_products')), edits: false, hints: [HINT, HINT] },
  { name: 'no edit_woocommerce_pos_stock', cashier: known(...PRODUCTS, 'edit_product'), edits: false, hints: [undefined, undefined] },
  { name: 'unknown permissions', cashier: { known: false, reason: 'offline', registry: true } as const, edits: false, hints: [HINT, HINT] },
  { name: 'no registry and no stock permission', cashier: { known: true, granted: [...PRODUCTS, 'edit_product'] } as const, edits: true, variations: true, hints: [undefined, undefined] },
  { name: 'no registry and unknown permissions', cashier: { known: false, reason: 'offline' } as const, edits: false, hints: [HINT, HINT] },
])('H1: with $name', ({ cashier, edits, variations, hints }) => {
  const { edit, productDenied, variationDenied } = mount(stub(cashier).asCatalogue).result.current;
  expect([productDenied, variationDenied]).toEqual(hints);
  expect(edit !== null).toBe(edits);
  if (!edit) return;
  expect(edit.targetOf(product)).toEqual({ productId: '80' });
  expect(edit.targetOf(variation)).toEqual(variations ? { productId: '102', variantId: '104' } : null);
});

test("H1: the permissions of now count instead of the start's, and close the edit when they go", () => {
  const { asCatalogue } = stub(known());
  const first = session();
  const { result, rerender } = renderHook(({ now }: { now?: CashierCapabilities }) => useStockEdit(asCatalogue, first, now),
    { initialProps: { now: known(...ALL) } as { now?: CashierCapabilities } });
  expect(result.current.edit).not.toBeNull();
  rerender({ now: known(...PRODUCTS, 'edit_product') });
  expect(result.current.edit).toBeNull();
  rerender({ now: undefined });
  expect(result.current.productDenied).toBe(HINT);
});

test('H2: the controller outlives a rerender and a renewed token, and the next read carries the new token', async () => {
  const { asCatalogue, headers } = stub();
  const { result, rerender } = mount(asCatalogue);
  const first = result.current;
  rerender({ session: session() });
  expect(result.current).toBe(first);
  rerender({ session: session('renewed') });
  expect(result.current).toBe(first);
  await act(async () => first.edit!.open({ productId: '80' }, 'stockOnHand'));
  expect(headers).toEqual([{ Authorization: 'renewed' }]);
});

test('H3: a saved product is pulled once', async () => {
  const { asCatalogue, catalogue, productEdit } = stub();
  await save(mount(asCatalogue).result, product);
  expect(productEdit.update).toHaveBeenCalledTimes(1);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(VARIATION_PULL_AGAIN_MS * 2);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(1);
});

test.each([false, true])('H4: a saved variation is pulled at once and again after 5 seconds (unmounted: %s)', async leaves => {
  const { asCatalogue, catalogue } = stub();
  const { result, unmount } = mount(asCatalogue);
  await save(result, variation);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(1);
  if (leaves) unmount();
  vi.advanceTimersByTime(4_999);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(2);
});

test('H5: an update that throws still pulls, and the cell says the change is unconfirmed', async () => {
  const { asCatalogue, catalogue, productEdit } = stub();
  productEdit.update.mockRejectedValue(new Error('timeout'));
  const { result } = mount(asCatalogue);
  const target = await save(result, product);
  expect(catalogue.replication.reSync).toHaveBeenCalledTimes(1);
  expect(result.current.edit!.stateOf(target).notice).toMatchObject({ kind: 'unconfirmed', field: 'stockOnHand' });
});

test('H6: a replication swapped by a re-download is the one pulled, also by the second pull', async () => {
  const { asCatalogue, catalogue } = stub();
  const { result } = mount(asCatalogue);
  const [first, second, third] = [catalogue.replication, { reSync: vi.fn() }, { reSync: vi.fn() }];
  catalogue.replication = second;
  await save(result, variation);
  catalogue.replication = third;
  vi.advanceTimersByTime(VARIATION_PULL_AGAIN_MS);
  expect([first, second, third].map(({ reSync }) => reSync.mock.calls.length)).toEqual([0, 1, 1]);
});

test('H7: without a session or a catalogue there is no controller', () => {
  expect(mount(stub().asCatalogue, null).result.current.edit).toBeNull();
  expect(mount(null).result.current.edit).toBeNull();
  expect(mount(null, null).result.current.edit).toBeNull();
});

test.each([
  { name: 'another cashier takes the till', next: session('second', 4) },
  { name: 'the cashier signs out', next: null },
])('W1: a save under way keeps its own cashier\'s token when $name', async ({ next }) => {
  const stubbed = stub();
  const answer = holdUpdate(stubbed);
  const { result, rerender } = mount(stubbed.asCatalogue);
  await save(result, product);
  const [context] = stubbed.productEdit.update.mock.calls[0];
  expect(context.headers).toEqual({ Authorization: 'first' });
  rerender({ session: next });
  expect(context.headers).toEqual({ Authorization: 'first' });
  if (next) {
    await act(async () => result.current.edit!.open({ productId: '80' }, 'stockOnHand'));
    expect(stubbed.headers).toEqual([{ Authorization: 'first' }, { Authorization: 'second' }]);
  }
  await answer();
});

test('W2: a save under way takes its own cashier\'s renewed token, and the controller does not start over', async () => {
  const stubbed = stub();
  const answer = holdUpdate(stubbed);
  const { result, rerender } = mount(stubbed.asCatalogue);
  const target = await save(result, product);
  const [context] = stubbed.productEdit.update.mock.calls[0];
  const saving = result.current;
  rerender({ session: session('renewed') });
  expect(context.headers).toEqual({ Authorization: 'renewed' });
  expect(result.current).toBe(saving);
  expect(result.current.edit!.stateOf(target).phase).toBe('saving');
  await answer();
  await act(async () => result.current.edit!.open(target, 'stockOnHand'));
  expect(stubbed.productEdit.read.mock.lastCall![0]).toBe(context);
});

test.each(['edit_products', 'edit_published_products'])('W3: without %s alone the editor is closed', missing => {
  const { edit, productDenied, variationDenied } = mount(stub(known(...ALL.filter(c => c !== missing))).asCatalogue).result.current;
  expect(edit).toBeNull();
  expect([productDenied, variationDenied]).toEqual([HINT, HINT]);
});

test('W4: no pull is sent while the write is open; it is sent once the store has answered', async () => {
  const stubbed = stub();
  const { reSync } = stubbed.catalogue.replication;
  const answer = holdUpdate(stubbed);
  await save(mount(stubbed.asCatalogue).result, variation);
  expect(stubbed.productEdit.update).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(VARIATION_PULL_AGAIN_MS);
  expect(reSync).not.toHaveBeenCalled();
  await answer();
  expect(reSync).toHaveBeenCalledTimes(1);
});
