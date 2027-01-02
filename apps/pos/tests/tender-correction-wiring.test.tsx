import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { TenderCorrectionOutcome } from '@tallyui/core';
import { addPosRefundCollection, createOrderBuilder, finalizeOrder, outboxLogger, type CommandTransport, type PosOrder, type useOrderOutbox } from '@tallyui/pos';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import type { CorrectTender } from '../lib/sale/tender-correction';
import stores from './fixtures/stores.json';

let options: Parameters<typeof useOrderOutbox>[0] | undefined;
vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  const useOrderOutbox: typeof pos.useOrderOutbox = given => { options = given; return pos.useOrderOutbox(given); };
  return { ...pos, useOrderOutbox, addPosRefundCollection: vi.fn(pos.addPosRefundCollection) };
});

beforeEach(() => {
  options = undefined;
  vi.mocked(addPosRefundCollection).mockClear();
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } });
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const LISTED = { orderCreate: 14, tenderCorrection: true } as const;
const DONE: TenderCorrectionOutcome = { kind: 'done', paymentId: 'store-2', methodId: 'pos_card' };
const catalogueWith = (capabilities: Catalogue['capabilities']) => ({ capabilities, connector: {} }) as unknown as Catalogue;

function sale(payment: Partial<PosOrder['payments'][number]> = {}): PosOrder {
  const now = new Date().toISOString();
  return {
    id: 'sale-1', commandId: 'command-1', createdAt: now, updatedAt: now, syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 600 },
    registerId: 'web', sessionId: 'session-1', currency: 'USD', pricesIncludeTax: false, lines: [], customer: null,
    payments: [{ id: 'pay-1', method: 'cash', methodId: 'pos_cash', amountMinor: 600, tenderedMinor: 1000, changeMinor: 400, sessionId: 'session-1', ...payment }],
    subtotalMinor: 600, discountMinor: 0, taxMinor: 0, totalMinor: 600, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  };
}
const CHANGE = { orderId: 'sale-1', paymentId: 'pay-1', to: { method: 'external', methodId: 'pos_card' }, by: '2' } as const;

type Box = Extract<ReturnType<typeof useOutbox>, { enabled: true }>;
function till(storage = getRxStorageMemory()) {
  const correctTender = vi.fn<CorrectTender>(async () => DONE);
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 600 } })),
  }));
  let box!: Box;
  let register: ReturnType<typeof useRegister> | undefined;
  function Probe() { const outbox = useOutbox(); if (outbox.enabled) box = outbox; return null; }
  function RegisterProbe() { register = useRegister(); return null; }
  const app = (catalogue: Catalogue, withRegister: boolean) => (
    <SessionProvider>
      <CatalogueContext.Provider value={{ catalogue, products: [], productsLoaded: true, status: 'ready' }}>
        <OutboxProvider transportFor={() => ({ send, correctTender })} storage={storage}>
          <Probe />
          {withRegister && <RegisterProvider><RegisterProbe /></RegisterProvider>}
        </OutboxProvider>
      </CatalogueContext.Provider>
    </SessionProvider>
  );
  const view = render(app(catalogueWith(undefined), false));
  return {
    correctTender, send, get box() { return box; }, get register() { return register!; }, unmount: view.unmount,
    show: (capabilities: Catalogue['capabilities'], withRegister = false) => {
      const catalogue = catalogueWith(capabilities);
      view.rerender(app(catalogue, withRegister));
      return (next: boolean) => view.rerender(app(catalogue, next));
    },
    opened: () => waitFor(() => expect(box.orders).not.toBeNull()),
  };
}
const atTheTill = () => ({ registerId: 'web', session: { id: 'session-1', status: 'open' } });

test('W-1: with the capability and the refunds open, a change reaches the transport and is written on the sale', async () => {
  const at = till();
  at.show(LISTED);
  await at.opened();
  await waitFor(() => expect(at.box.tenderCorrectionReady).toBe(true));
  at.box.bindTill(atTheTill);
  await act(async () => { await at.box.orders!.insert(sale()); });
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual(DONE); });
  expect(at.correctTender.mock.calls).toEqual([[{ storeOrderId: '901', clientOrderId: 'sale-1', paymentId: 'pay-1',
    commandId: expect.any(String), methodId: 'pos_card', amountMinor: 600, currency: 'USD' }]]);
  expect((await at.box.orders!.findOne('sale-1').exec())!.toJSON().payments[0]).toMatchObject({
    id: 'pay-1', method: 'external', methodId: 'pos_card', correctedFrom: [{ method: 'cash', methodId: 'pos_cash', by: '2', storePaymentId: 'store-2' }] });
  // Once the reader is taken away the till knows no register, so nothing is asked.
  at.box.bindTill(null);
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual({ kind: 'blocked', reason: 'unavailable' }); });
  expect(at.correctTender).toHaveBeenCalledTimes(1);
});

test('W-2 (row 15): a store that does not list the change never has its refunds opened', async () => {
  const at = till();
  at.show({ orderCreate: 14 });
  await at.opened();
  at.box.bindTill(atTheTill);
  await act(async () => { await at.box.orders!.insert(sale()); });
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual({ kind: 'not_offered' }); });
  expect(at.box.tenderCorrectionReady).toBe(false);
  expect(addPosRefundCollection).not.toHaveBeenCalled();
  expect(at.correctTender).not.toHaveBeenCalled();
});

test('W-3 (row 16): refunds that cannot open cost the change of method only, with one warning', async () => {
  const warn = vi.spyOn(outboxLogger, 'warn').mockImplementation(() => {});
  vi.mocked(addPosRefundCollection).mockRejectedValueOnce(new Error('storage failed'));
  const at = till();
  at.show(LISTED);
  await at.opened();
  await waitFor(() => expect(warn).toHaveBeenCalled());
  at.show(LISTED);
  expect(at.box.tenderCorrectionReady).toBe(false);
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual({ kind: 'not_offered' }); });
  const builder = createOrderBuilder({ currency: 'USD', taxContext: { getTaxRatePpm: () => 0, pricesIncludeTax: false } });
  builder.addLine({ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, unitPrice: { amount: 300, currency: 'USD' } });
  builder.addPayment({ method: 'cash', amountMinor: 600 });
  const sold = finalizeOrder(builder.getSnapshot());
  await act(async () => { await at.box.record(sold); });
  await waitFor(() => expect(at.send).toHaveBeenCalledTimes(1));
  await waitFor(async () => expect((await at.box.orders!.findOne(sold.id).exec())?.syncStatus).toBe('applied'));
  expect(addPosRefundCollection).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls).toEqual([['Refunds could not open, so no payment method can be changed', { error: 'Error' }]]);
});

test('W-4: a capability that arrives after the outbox opened is used by that same outbox', async () => {
  const at = till();
  await at.opened();
  const { orders } = at.box;
  at.box.bindTill(atTheTill);
  await act(async () => { await orders!.insert(sale()); });
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual({ kind: 'not_offered' }); });
  at.show(LISTED);
  await waitFor(() => expect(at.box.tenderCorrectionReady).toBe(true));
  expect(at.box.orders).toBe(orders);
  await act(async () => { expect(await at.box.correctTender(CHANGE)).toEqual(DONE); });
  expect(at.correctTender).toHaveBeenCalledTimes(1);
});

test('W-5: the register provider says which register and session the till is at, and takes that back', async () => {
  const at = till();
  const withRegister = at.show(LISTED);
  await at.opened();
  await waitFor(() => expect(at.box.tenderCorrectionReady).toBe(true));
  const now = () => options!.tenderCorrection!(options!.storeKey!)!.till();
  expect(now()).toBeUndefined();
  withRegister(true);
  await waitFor(() => expect(at.register.boundRegisterId).not.toBeNull());
  await waitFor(() => expect(now()).toEqual({ registerId: 'web' }));
  await act(async () => { await at.register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(at.register.session?.status).toBe('open'));
  const { id } = at.register.session!;
  expect(now()).toEqual({ registerId: 'web', session: { id, status: 'open' } });
  await act(async () => { await at.register.actions.startCounting(); });
  await waitFor(() => expect(now()).toEqual({ registerId: 'web', session: { id, status: 'counting' } }));
  act(() => at.register.setSetting(false));
  await waitFor(() => expect(now()).toEqual({ registerId: 'web' }));
  withRegister(false);
  expect(now()).toBeUndefined();
});

test('W-6: a change still waiting from before a reload is asked about by itself', async () => {
  const storage = getRxStorageMemory();
  const before = till(storage);
  await before.opened();
  const { orders } = before.box;
  await act(async () => { await orders!.insert(sale({ correction: { commandId: 'asked-1', method: 'external', methodId: 'pos_card', by: '2', at: new Date().toISOString() } })); });
  before.unmount();
  await waitFor(() => expect(orders!.database.closed).toBe(true));
  // The refunds open after the outbox's first look, so the second one asks, 10 seconds later.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const after = till(storage);
  after.show(LISTED);
  await vi.waitFor(() => expect(after.box.orders && after.box.tenderCorrectionReady).toBe(true));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  await vi.waitFor(() => expect(after.correctTender.mock.calls).toEqual([[expect.objectContaining({ paymentId: 'pay-1', commandId: 'asked-1', only: 'read' })]]));
  await vi.waitFor(async () => expect((await after.box.orders!.findOne('sale-1').exec())!.toJSON().payments[0]).toMatchObject({ methodId: 'pos_card' }));
});
