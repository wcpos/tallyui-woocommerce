import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConnectorUnauthorizedError, paymentMethodOf, type PaymentMethodDescriptor, type StoreOrder, type TenderCorrectionOutcome } from '@tallyui/core';
import { addPosRefundCollection, outboxLogger, type PosOrder } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { Text } from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StoredPayments } from '../components/stored-payments';
import { saveSession } from '../lib/auth/session';
import { SessionProvider } from '../lib/auth/session-context';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { OnlineStatusContext } from '../lib/online/online-status';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import type { CorrectTender } from '../lib/sale/tender-correction';
import stores from './fixtures/stores.json';

vi.mock('@tallyui/pos', async importOriginal => {
  const pos = await importOriginal<typeof import('@tallyui/pos')>();
  return { ...pos, addPosRefundCollection: vi.fn(pos.addPosRefundCollection) };
});

beforeEach(() => {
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

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Payment = PosOrder['payments'][number];
const CASH: Payment = { id: 'pay-1', method: 'cash', methodId: 'pos_cash', amountMinor: 600, tenderedMinor: 1000, changeMinor: 400 };
const CARD: Payment = { id: 'pay-1', method: 'external', methodId: 'pos_card', amountMinor: 600 };
const waiting = (): Payment => ({ ...CASH, correction: { commandId: 'asked-1', method: 'external', methodId: 'pos_card', by: '2', at: new Date().toISOString() } });
const METHODS: PaymentMethodDescriptor[] = [
  { ...paymentMethodOf('cash'), id: 'pos_cash', title: 'Cash' },
  { ...paymentMethodOf('external'), id: 'pos_card', title: 'Card' },
  { ...paymentMethodOf('external'), id: 'bacs', title: 'Bank transfer' },
];
const LISTED = { orderCreate: 14, tenderCorrection: true } as const;
const done = (methodId = 'pos_card'): TenderCorrectionOutcome => ({ kind: 'done', paymentId: 'store-2', methodId });

/** The store order as the list has it: the sale's payments under the same ids, unless a test says otherwise. */
const storeOrder = (payments: Payment[], over: Partial<StoreOrder> = {}): StoreOrder => ({
  id: '901', reference: '901', status: 'completed', placedAt: '2027-01-02T10:00:00Z', currency: 'USD', clientOrderId: 'sale-1',
  pricesIncludeTax: false, customer: null, lines: [], fees: [], shipping: [], coupons: [], taxLines: [], refunds: [],
  payments: payments.map(({ id, methodId, amountMinor }) => ({ id, method: methodId!, amountMinor })),
  discountMinor: 0, discountTaxMinor: 0, taxMinor: 0, totalMinor: 600, ...over,
});

interface Shown { order: StoreOrder; canChange: boolean; methods: PaymentMethodDescriptor[]; online: boolean; capabilities: Catalogue['capabilities'] }

/** A till with an open session, the sale finished in it, and that sale's order on screen. */
async function till(payments: Payment[], { stored = true, ...first }: Partial<Shown> & { stored?: boolean } = {}) {
  const correctTender = vi.fn<CorrectTender>(async () => done());
  const onChanged = vi.fn();
  const storage = getRxStorageMemory();
  let register!: NonNullable<ReturnType<typeof useRegister>>;
  let orders!: NonNullable<Extract<ReturnType<typeof useOutbox>, { enabled: true }>['orders']>;
  const catalogues = new Map<Catalogue['capabilities'], Catalogue>();
  const catalogueOf = (capabilities: Catalogue['capabilities']) => {
    if (!catalogues.has(capabilities)) catalogues.set(capabilities, { capabilities, connector: {} } as unknown as Catalogue);
    return catalogues.get(capabilities)!;
  };
  let shown: Shown = { order: storeOrder(payments), canChange: true, methods: METHODS, online: true, capabilities: LISTED, ...first };
  function Screen() {
    register = useRegister()!;
    const outbox = useOutbox();
    if (outbox.enabled && outbox.orders) orders = outbox.orders;
    return <StoredPayments order={shown.order} orders={outbox.enabled ? outbox.orders : null} canChange={shown.canChange} paymentMethods={shown.methods}
      cashier={{ id: '2', name: 'Paul' }} onChanged={onChanged}><Text testID="rows-as-today">Cash $6.00</Text></StoredPayments>;
  }
  const app = () => (
    <SessionProvider>
      <CatalogueContext.Provider value={{ catalogue: catalogueOf(shown.capabilities), products: [], productsLoaded: true, status: 'ready' }}>
        <OnlineStatusContext.Provider value={{ status: shown.online ? 'online-website-available' : 'offline' }}>
          <OutboxProvider transportFor={() => ({ send: vi.fn(), correctTender })} storage={storage}>
            <RegisterProvider><Screen /></RegisterProvider>
            <PortalHost />
          </OutboxProvider>
        </OnlineStatusContext.Provider>
      </CatalogueContext.Provider>
    </SessionProvider>
  );
  const view = render(app());
  await waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.session?.status).toBe('open'));
  const sessionId = register.session!.id, now = new Date().toISOString();
  const sale: PosOrder = {
    id: 'sale-1', commandId: 'command-1', createdAt: now, updatedAt: now, syncStatus: 'applied', serverRefs: { orderId: '901', totalMinor: 600 },
    registerId: 'web', sessionId, currency: 'USD', pricesIncludeTax: false, lines: [], customer: null,
    payments: payments.map(payment => ({ ...payment, sessionId })),
    subtotalMinor: 600, discountMinor: 0, taxMinor: 0, totalMinor: 600, taxRounding: { granularity: 'per_line_items', mode: 'half_up' },
  };
  const insert = (over: Partial<PosOrder> = {}) => act(async () => { await orders.insert({ ...sale, ...over }); });
  if (stored) await insert();
  return {
    correctTender, onChanged, insert, get register() { return register; },
    show: (next: Partial<Shown>) => { shown = { ...shown, ...next }; view.rerender(app()); },
    payment: async (at = 0) => (await orders.findOne('sale-1').exec())!.toJSON().payments[at],
  };
}

const row = (id = 'pay-1') => screen.getByTestId(`sale-payment-${id}`).textContent;
const button = (id = 'pay-1') => screen.queryByTestId(`sale-payment-change-${id}`);
const offers = () => waitFor(() => expect(button()).not.toBeNull());
const asToday = () => waitFor(() => {
  expect(screen.queryByTestId('sale-payments')).toBeNull();
  expect(screen.getByTestId('rows-as-today').textContent).toBe('Cash $6.00');
});
/** The library's rows, which name the payment and offer no change. */
const rowsOnly = () => waitFor(() => { expect(row()).toContain('$6.00'); expect(button()).toBeNull(); });
const pick = (title: string, id = 'pay-1') => { fireEvent.click(button(id)!); fireEvent.click(screen.getByRole('radio', { name: title })); };
const press = (testID: string) => act(async () => { fireEvent.click(screen.getByTestId(testID)); });

test('P-1, P-19: cash becomes a card payment in an open session, before and after the order is read again', async () => {
  const at = await till([CASH]);
  await offers();
  expect(screen.queryByTestId('rows-as-today')).toBeNull();
  pick('Card');
  await press('tender-change-confirm');
  await waitFor(() => expect(screen.getByTestId('sale-payment-changed-pay-1').textContent).toBe('Changed from Cash'));
  expect(row()).toMatch(/^Card\$6\.00/);
  expect(at.correctTender.mock.calls).toEqual([[{ storeOrderId: '901', clientOrderId: 'sale-1', paymentId: 'pay-1', commandId: expect.any(String),
    methodId: 'pos_card', amountMinor: 600, currency: 'USD' }]]);
  expect(at.onChanged).toHaveBeenCalledTimes(1);
  expect(await at.payment()).toMatchObject({ method: 'external', methodId: 'pos_card', correctedFrom: [{ by: '2', byName: 'Paul', storePaymentId: 'store-2' }] });
  // The list on screen still has the old id here, and the store's new one after the next read.
  await offers();
  at.show({ order: storeOrder([{ ...CARD, id: 'STORE-2' }]) });
  await offers();
  expect(row()).toMatch(/^Card\$6\.00/);
});

test('P-2: a card payment that becomes cash was tendered in full', async () => {
  const at = await till([CARD]);
  at.correctTender.mockResolvedValue(done('pos_cash'));
  await offers();
  pick('Cash');
  await press('tender-change-confirm');
  await waitFor(() => expect(row()).toMatch(/^Cash\$6\.00/));
  expect(at.correctTender.mock.calls[0][0].methodId).toBe('pos_cash');
  const payment = await at.payment();
  expect(payment).toMatchObject({ method: 'cash', methodId: 'pos_cash', amountMinor: 600, tenderedMinor: 600 });
  expect(payment).not.toHaveProperty('changeMinor');
});

test('P-3: of two payments only the picked one changes', async () => {
  const at = await till([{ ...CASH, amountMinor: 400 }, { ...CARD, id: 'pay-2', amountMinor: 200 }]);
  at.correctTender.mockResolvedValue(done('bacs'));
  await waitFor(() => expect([button('pay-1'), button('pay-2')]).not.toContain(null));
  const other = await at.payment(0);
  pick('Bank transfer', 'pay-2');
  await press('tender-change-confirm');
  await waitFor(() => expect(row('pay-2')).toMatch(/^Bank transfer\$2\.00/));
  expect(row('pay-1')).toMatch(/^Cash\$4\.00/);
  expect(at.correctTender.mock.calls.map(([asked]) => [asked.paymentId, asked.amountMinor])).toEqual([['pay-2', 200]]);
  expect(await at.payment(0)).toEqual(other);
  expect(await at.payment(1)).toMatchObject({ methodId: 'bacs', amountMinor: 200 });
});

test('P-4: an amount cash cannot be paid in is refused in the sheet, and nothing is sent', async () => {
  const [cash, ...others] = METHODS;
  const at = await till([{ ...CARD, amountMinor: 603 }], {
    methods: [{ ...cash, defaults: { ...cash.defaults, rounding: { incrementMinor: 5, mode: 'nearest' } } }, ...others] });
  await offers();
  pick('Cash');
  expect(screen.getByRole('alert').textContent).toBe("$6.03 can't be paid with Cash: it only takes multiples of $0.05.");
  await press('tender-change-confirm');
  expect(at.correctTender).not.toHaveBeenCalled();
  expect(await at.payment()).not.toHaveProperty('correction');
});

test('P-5: a sale with a store refund keeps its rows without a button', async () => {
  const at = await till([CASH]);
  await offers();
  at.show({ order: storeOrder([CASH], { refunds: [{ id: '902', amountMinor: 100 }] as StoreOrder['refunds'] }) });
  await rowsOnly();
});

test('P-6: a sale another stored sale took the place of keeps its rows without a button', async () => {
  const at = await till([CASH]);
  await offers();
  await at.insert({ id: 'sale-2', commandId: 'command-2', saleId: 'sale-1' });
  await rowsOnly();
});

const NOT_CONFIRMED = 'Your store has not confirmed the change from Cash to Card. It still counts as Cash here.';

test('P-7: a change the store did not confirm waits under the old method, with no second change offered', async () => {
  const at = await till([CASH]);
  at.correctTender.mockResolvedValue({ kind: 'retry', reason: 'timeout', sent: true });
  await offers();
  pick('Card');
  await press('tender-change-confirm');
  await waitFor(() => expect(screen.getByTestId('sale-payment-waiting-pay-1').textContent).toBe(NOT_CONFIRMED));
  expect(row()).toMatch(/^Cash\$6\.00/);
  expect(screen.getByTestId('sale-payment-check-pay-1').textContent).toBe('Check again');
  expect(button()).toBeNull();
  expect(at.onChanged).not.toHaveBeenCalled();
  expect(await at.payment()).toMatchObject({ method: 'cash', methodId: 'pos_cash', correction: { methodId: 'pos_card' } });
});

test('P-8: "Check again" settles a waiting change under the same command', async () => {
  const at = await till([waiting()]);
  await screen.findByTestId('sale-payment-waiting-pay-1');
  await press('sale-payment-check-pay-1');
  await waitFor(() => expect(row()).toMatch(/^Card\$6\.00/));
  expect(screen.queryByTestId('sale-payment-waiting-pay-1')).toBeNull();
  expect(screen.getByTestId('sale-payments-message').textContent).toBe('Payment changed to Card.');
  expect(at.correctTender.mock.calls.map(([asked]) => asked.commandId)).toEqual(['asked-1']);
  expect(at.onChanged).toHaveBeenCalledTimes(1);
});

test('P-9: a waiting change stays in sight when the right, and then the capability, is gone', async () => {
  const at = await till([waiting()], { canChange: false });
  at.correctTender.mockResolvedValue({ kind: 'retry', reason: 'timeout', sent: false });
  expect((await screen.findByTestId('sale-payment-waiting-pay-1')).textContent).toBe(NOT_CONFIRMED);
  expect(button()).toBeNull();
  await waitFor(async () => {
    await press('sale-payment-check-pay-1');
    expect(screen.getByTestId('sale-payments-message').textContent).toBe('Your store could not be reached. The change is still not confirmed.');
  });
  const asked = at.correctTender.mock.calls.length;
  at.show({ canChange: true, capabilities: { orderCreate: 14 } });
  expect(screen.getByTestId('sale-payment-waiting-pay-1').textContent).toBe(NOT_CONFIRMED);
  expect(row()).toMatch(/^Cash\$6\.00/);
  expect(button()).toBeNull();
  await press('sale-payment-check-pay-1');
  await waitFor(() => expect(screen.getByTestId('sale-payments-message').textContent).toBe("This payment can't be changed now."));
  expect(at.correctTender).toHaveBeenCalledTimes(asked);
  expect(await at.payment()).toMatchObject({ correction: { commandId: 'asked-1' } });
});

test('P-10: once the session the sale was taken in is closed, no change is offered', async () => {
  const at = await till([CASH]);
  await offers();
  await act(async () => { await at.register.actions.startCounting(); });
  await rowsOnly();
  await act(async () => { await at.register.actions.closeSession({ counted: { cash: 10000 } }); });
  await waitFor(() => expect(at.register.session?.status).not.toBe('counting'));
  await rowsOnly();
});

test('P-11: offline no change can start', async () => {
  const at = await till([CASH]);
  await offers();
  at.show({ online: false });
  await rowsOnly();
  at.show({ online: true });
  await offers();
});

test('P-12: a sign-in the store does not accept leaves the payment as it was, with nothing waiting', async () => {
  const at = await till([CASH]);
  at.correctTender.mockRejectedValue(new ConnectorUnauthorizedError('HTTP 401', 401));
  await offers();
  pick('Card');
  await press('tender-change-confirm');
  await waitFor(() => expect(screen.getByRole('alert').textContent)
    .toBe('Your store did not accept the sign-in, so the payment was not changed. Sign in again, then try again.'));
  const payment = await at.payment();
  expect(payment).toMatchObject({ method: 'cash', methodId: 'pos_cash' });
  expect(payment).not.toHaveProperty('correction');
  expect(at.onChanged).not.toHaveBeenCalled();
});

test('P-13: with register sessions off no change is offered', async () => {
  const at = await till([CASH]);
  await offers();
  act(() => at.register.setSetting(false));
  await rowsOnly();
});

// Row 14's other half, a database that takes no writes, reaches this component as the same answer (R-3 in orders-route-edit).
test('P-14: without the right the rows stand as they are', async () => {
  const at = await till([CASH]);
  await offers();
  at.show({ canChange: false });
  await asToday();
});

test('P-15: with a store that does not list the change the rows stand as they are, and no refunds are opened', async () => {
  const at = await till([CASH], { capabilities: { orderCreate: 14 } });
  await asToday();
  expect(addPosRefundCollection).not.toHaveBeenCalled();
  at.show({ capabilities: LISTED });
  await offers();
});

// That one warning is all, and that a sale still goes out, is W-3 in tender-correction-wiring.
test('P-16: with refunds that cannot open the rows stand as they are', async () => {
  const warn = vi.spyOn(outboxLogger, 'warn').mockImplementation(() => {});
  vi.mocked(addPosRefundCollection).mockRejectedValueOnce(new Error('storage failed'));
  await till([CASH]);
  await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  await asToday();
});

test.each<[string, StoreOrder['payments']]>([
  ['in number', [{ id: 'pay-1', method: 'pos_cash', amountMinor: 600 }, { id: 'pay-2', method: 'pos_card', amountMinor: 100 }]],
  ['in an id the till does not know', [{ id: 'pay-9', method: 'pos_cash', amountMinor: 600 }]],
  ['in a payment without an id', [{ method: 'pos_cash', amountMinor: 600 }]],
  ['in an amount', [{ id: 'pay-1', method: 'pos_cash', amountMinor: 500 }]],
])("P-17: when the store's payments differ %s the rows stand as they are", async (_, payments) => {
  const at = await till([CASH]);
  await offers();
  at.show({ order: storeOrder([CASH], { payments }) });
  await asToday();
});

test('P-18: an order this till has no sale of keeps its rows as they are', async () => {
  const at = await till([CASH], { stored: false });
  await asToday();
  await at.insert();
  await offers();
  // A copy of the order carries the first one's client id, but is not the order the sale became.
  at.show({ order: storeOrder([CASH], { id: '950' }) });
  await asToday();
});
