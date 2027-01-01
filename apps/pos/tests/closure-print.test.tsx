import { useSyncExternalStore } from 'react';
import { noTaxSettings } from './fixtures/store-settings';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import type { OrderCreateEnvelope } from '@tallyui/core';
import { formatClosureDate, type Closure, type CommandTransport, type RegisterSession } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { ClosurePrint } from '../components/closure-print';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { takeCash } from './tender-helpers';
import { openRegisterPanel, sessionsOff, toggleRegisterSessions } from './cart-head-helpers';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

// While `lag` holds a closure, the screens read it as the last one, as in a snapshot from before the newer close.
let lag: Closure | null = null;
const readers = new Set<() => void>();
const setLag = (closure: Closure | null) => { lag = closure; readers.forEach(read => read()); };
vi.mock('../lib/register/register-context', async original => {
  const real = await original<typeof import('../lib/register/register-context')>();
  return { ...real, useRegister: () => {
    const register = real.useRegister();
    const lastClosure = useSyncExternalStore(read => { readers.add(read); return () => { readers.delete(read); }; }, () => lag);
    return lastClosure ? { ...register, lastClosure } : register;
  } };
});

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
  sessionsOff();
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000,
      user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => { cleanup(); lag = null; dismissToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function setup() {
  let register!: ReturnType<typeof useRegister>;
  let outbox!: ReturnType<typeof useOutbox>;
  function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
  const send = vi.fn<CommandTransport<OrderCreateEnvelope>['send']>(async batch => ({
    kind: 'results', results: batch.map(envelope => ({ id: envelope.id, status: 'applied', serverRefs: { orderId: '115', totalMinor: 300 } })),
  }));
  const view = render(
    <SessionProvider>
      <OutboxProvider transportFor={() => ({ send })} storage={getRxStorageMemory()}>
        <RegisterProvider>
          <Probe />
          <SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency} products={products}
            storeName={stores[0].name} locale={stores[0].locale} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
            onSwitchCashier={async () => null} cashiers={[]} />
          <PortalHost />
        </RegisterProvider>
      </OutboxProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(register.boundRegisterId).not.toBeNull());
  if (!outbox.enabled || !outbox.orders) throw new Error('Order store not ready');
  return { ...view, get register() { return register; }, orders: outbox.orders, send };
}

async function payCash() {
  fireEvent.click(screen.getByText('Espresso'));
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(1000);
  expect(await screen.findByTestId('receipt-order')).not.toBeNull();
}

async function openRegister() {
  await toggleRegisterSessions();
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  fireEvent.click(screen.getByTestId('open-register-button'));
  await screen.findByTestId('cart-empty');
  // The open's render comes from the session subscription, outside act, and RNW's Pressable takes its new onPress in a
  // passive effect: under CI load a tile tapped now still holds the closed till's refusal. The empty act waits a task.
  await act(async () => {});
}

async function closeRegister(counted: string) {
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: counted } });
  fireEvent.click(screen.getByTestId('count-close'));
  await screen.findByTestId('closure-print');
  await screen.findByTestId('closure-print-document');
}

test('ClosurePrint renders the figures from a real float, paid-out movement and sale', async () => {
  const app = await setup();
  await openRegister();
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-paid-out'));
  fireEvent.change(await screen.findByTestId('movement-amount'), { target: { value: '20.00' } });
  fireEvent.change(screen.getByTestId('movement-reason'), { target: { value: 'Milk' } });
  fireEvent.click(screen.getByTestId('movement-confirm'));
  await waitFor(() => expect(within(screen.getByTestId('register-panel-expected')).getByText('$80.00')).not.toBeNull());
  await waitFor(() => expect(screen.queryByTestId('movement-confirm')).toBeNull());
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await closeRegister('83.00');
  const closure = app.register.lastClosure!;
  const registerName = app.register.registerName;
  app.unmount();
  render(<ClosurePrint closure={closure} storeName={stores[0].name} currency="USD" locale="en_US" />);
  const root = screen.getByTestId('closure-print-document');
  const report = within(root);
  expect(root.textContent).toContain(stores[0].name);
  expect(root.textContent).toContain('Closure #1');
  expect(registerName).toMatch(/^Register /);
  expect(report.getByText(`Register: ${registerName}`)).not.toBeNull();
  expect(root.textContent).not.toContain(closure.register_id);
  expect(report.getByText(/^Opened:/).textContent).toMatch(/ Paul$/);
  expect(report.getByText(/^Closed:/).textContent).toMatch(/ Paul$/);
  expect(report.getByText('Cashiers: Paul')).not.toBeNull();
  expect(report.queryByText(/^(Opened|Closed|Cashiers):.*\b2$/)).toBeNull();
  expect(report.queryByText(/^Approver:/)).toBeNull();
  expect(report.queryAllByText(/:\s*$/)).toHaveLength(0);
  expect(report.getByText('Counted: $100.00')).not.toBeNull();
  expect(report.getByText(/Paid out: \$20\.00 — Milk/)).not.toBeNull();
  expect(report.getByText('Expected: $83.00')).not.toBeNull();
  expect(report.getByText('Counted: $83.00')).not.toBeNull();
  expect(report.getByText('Expected: $83.00').parentElement!.textContent).toContain('Variance: $0.00');
  expect(report.getByText('Period sales: $3.00')).not.toBeNull();
  expect(report.getByText('Transactions: 1')).not.toBeNull();
  const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', hour12: false });
  expect(report.getByText(/^Opened:/).textContent).toContain(dates.format(new Date(closure.opened_at)));
  expect(report.getByText(/^Closed:/).textContent).toContain(dates.format(new Date(closure.closed_at)));
  expect(getComputedStyle(root).display).toBe('none');
}, 20_000);

/** A stubbed print dialog that keeps the text and mark of the document in the page at each print. */
function spyPrint() {
  let documents: string[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const page = screen.queryByTestId('closure-print-document');
    documents = [...documents, `${page?.getAttribute('data-print')}: ${page?.textContent}`];
  });
  return { print, get documents() { return documents; } };
}
const pause = (ms = 100) => act(() => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
/** Done, then the next session with the same float, up to its toast: that comes after the session reads open. */
async function doneAndOpenAgain(app: Awaited<ReturnType<typeof setup>>) {
  fireEvent.click(screen.getByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
  fireEvent.change(await screen.findByTestId('open-register-amount'), { target: { value: '100.00' } });
  dismissToast();
  fireEvent.click(screen.getByTestId('open-register-button'));
  await waitFor(() => expect(app.register.session?.status).toBe('open'));
  await screen.findByTestId('cart-empty');
  await waitFor(() => expect(getToasts().some(({ title }) => title.startsWith('✓ Register open'))).toBe(true));
  await act(async () => {});
}

test('the count names the register, the store, the opening time and the cashier, and its button closes and prints', async () => {
  const app = await setup();
  await openRegister();
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  expect((await screen.findByTestId('count-title')).textContent).toBe(`Close ${app.register.registerName}`);
  const { time } = formatClosureDate(app.register.session!.opened_at_gmt, { timezone: 'device', locale: 'en-US' });
  expect(time).toMatch(/^\d\d:\d\d$/);
  expect(screen.getByTestId('count-description').textContent).toBe(`${stores[0].name} · open since ${time} · Paul`);
  expect(screen.getByTestId('count-close').textContent).toBe('Close & print');
}, 20_000);

test('a close prints once with the complete document already in the DOM, and so does the next one', async () => {
  const app = await setup();
  await openRegister();
  const printer = spyPrint();
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalled());
  await pause();
  expect(printer.print).toHaveBeenCalledTimes(1);
  for (const part of ['closure: ', stores[0].name, 'Closure #1', 'Counted: $100.00']) expect(printer.documents[0]).toContain(part);
  await doneAndOpenAgain(app);
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(2));
  await pause();
  expect(printer.print).toHaveBeenCalledTimes(2);
  expect(printer.documents[1]).toContain('Closure #2');
}, 30_000);

test('a close whose print fails keeps its sheet, says why, and offers the first print from there', async () => {
  const app = await setup();
  await openRegister();
  const { print } = spyPrint();
  await closeRegister('100.00');
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  await doneAndOpenAgain(app);
  dismissToast();
  print.mockImplementation(() => { throw new Error('no printer'); });
  const failed = [expect.objectContaining({ title: 'The closure did not print: no printer', type: 'error' })];
  await closeRegister('100.00');
  await waitFor(() => expect(getToasts()).toEqual(failed));
  expect(screen.getByTestId('closure-title').textContent).toBe('Closure #2 written');
  fireEvent.click(screen.getByTestId('closure-print'));
  expect((await screen.findByTestId('print-sheet-print')).textContent).toBe('Print closure');
  dismissToast();
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  expect(getToasts()).toEqual(failed);
  expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print closure');
}, 30_000);

test('a close that is refused prints nothing and draws no closing sheet', async () => {
  const app = await setup();
  await openRegister();
  const { print } = spyPrint();
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-close'));
  fireEvent.change(await screen.findByTestId('count-amount'), { target: { value: '100.00' } });
  await waitFor(() => expect(app.register.session?.status).toBe('counting'));
  const session = await app.orders.database.collections.register_sessions!.findOne(app.register.session!.id).exec();
  vi.spyOn(session!, 'incrementalModify').mockRejectedValue(new Error('disk full'));
  fireEvent.click(screen.getByTestId('count-close'));
  expect((await screen.findByTestId('count-error')).textContent).not.toBe('');
  await pause();
  expect(print).not.toHaveBeenCalled();
  expect(screen.queryByTestId('closure-sheet')).toBeNull();
}, 20_000);

test('the closing sheet opens its document before it prints again, and closing that leaves the sheet', async () => {
  const app = await setup();
  await openRegister();
  const printer = spyPrint();
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('closure-print'));
  const sheet = within(await screen.findByTestId('closure-written-print-sheet'));
  expect(sheet.getByTestId('closure-preview-document').textContent).toContain('Closure #1');
  const closed = formatClosureDate(app.register.lastClosure!.closed_at, { timezone: 'device', locale: 'en-US' }).datetime;
  expect(sheet.getByTestId('print-sheet-description').textContent).toBe(`${app.register.registerName} · ${closed}`);
  await pause();
  expect(sheet.getByTestId('print-sheet-print').textContent).toBe('Print again');
  expect(printer.print).toHaveBeenCalledTimes(1);
  fireEvent.click(sheet.getByTestId('print-sheet-print'));
  expect(printer.print).toHaveBeenCalledTimes(2);
  for (const part of ['closure: ', stores[0].name, 'Closure #1', 'Counted: $100.00']) expect(printer.documents[1]).toContain(part);
  fireEvent.click(sheet.getByTestId('print-sheet-close'));
  await waitFor(() => expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull());
  expect(screen.getByTestId('closure-sheet')).not.toBeNull();
  fireEvent.click(screen.getByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
}, 20_000);

/** A till closed once and open again, with that closure's view and its print sheet open over the register panel. */
async function openCopy() {
  const app = await setup();
  await openRegister();
  const printer = spyPrint();
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('closure-print'));
  await waitFor(() => expect(screen.getByTestId('print-sheet-print').textContent).toBe('Print again'));
  fireEvent.click(screen.getByTestId('print-sheet-print'));
  await doneAndOpenAgain(app);
  await openRegisterPanel();
  fireEvent.click(await screen.findByTestId('register-panel-open-closure'));
  fireEvent.click(await screen.findByTestId('closure-reprint'));
  await screen.findByTestId('closure-written-print-sheet');
  await screen.findByTestId('closure-print-document');
  await act(async () => {});
  return { app, printer };
}
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

test('#1008 L-7, L-11: the closure opened from the panel prints as a copy, the prints of the close itself do not', async () => {
  const { printer } = await openCopy();
  expect(printer.print).toHaveBeenCalledTimes(2);
  for (const page of printer.documents) expect(page).not.toContain('Copy');
  const sheet = within(screen.getByTestId('closure-written-print-sheet'));
  expect(sheet.getByTestId('closure-preview-document').textContent).toContain('Copy');
  expect(sheet.getByTestId('print-sheet-print').textContent).toBe('Print closure');
  expect(screen.getAllByTestId('closure-print-document')).toHaveLength(1);
  fireEvent.click(sheet.getByTestId('print-sheet-print'));
  expect(printer.print).toHaveBeenCalledTimes(3);
  for (const part of ['closure: ', 'Closure #1', 'Copy', 'Counted: $100.00']) expect(printer.documents[2]).toContain(part);
  expect(sheet.getByTestId('print-sheet-print').textContent).toBe('Print again');
  // Escape takes one layer at a time: the print sheet, the view, then the panel.
  escape();
  await waitFor(() => expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull());
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
  escape();
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(screen.queryByTestId('closure-print-document')).toBeNull();
  expect(screen.getByTestId('register-panel')).not.toBeNull();
  expect(screen.getByTestId('cart-pane').closest('[data-print="hide"]')).toBeNull();
  fireEvent.click(screen.getByTestId('register-panel-open-closure'));
  fireEvent.click(await screen.findByTestId('closure-reprint'));
  expect((await screen.findByTestId('print-sheet-print')).textContent).toBe('Print closure');
  escape();
  await waitFor(() => expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull());
  expect(screen.getByTestId('cart-pane').closest('[data-print="hide"]')).not.toBeNull();
  escape();
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(screen.getByTestId('cart-pane').closest('[data-print="hide"]')).toBeNull();
  escape();
  await waitFor(() => expect(screen.queryByTestId('register-panel')).toBeNull());
}, 30_000);

test('#1008 L-8: the view and its print sheet go with the panel, and neither is on the next panel or closing sheet', async () => {
  const { printer } = await openCopy();
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  await openRegisterPanel();
  expect(await screen.findByTestId('register-panel-open-closure')).not.toBeNull();
  await pause();
  expect(screen.queryByTestId('closure-panel')).toBeNull();
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  await waitFor(() => expect(screen.queryByTestId('register-panel')).toBeNull());
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(3));
  await pause();
  expect(screen.getByTestId('closure-title').textContent).toBe('Closure #2 written');
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  expect(printer.documents[2]).not.toContain('Copy');
}, 30_000);

test('#1008 R-5: another last closure takes the view and its print sheet away for good', async () => {
  const { app } = await openCopy();
  const closure = app.register.lastClosure!;
  act(() => setLag({ ...closure, id: 'another', number: 7 }));
  await waitFor(() => expect(screen.queryByTestId('closure-panel')).toBeNull());
  expect(screen.queryByTestId('closure-written-print-sheet')).toBeNull();
  act(() => setLag(null));
  await pause();
  expect(screen.getByTestId('register-panel-open-closure').textContent).toContain('Closure 1');
  expect(screen.queryByTestId('closure-panel')).toBeNull();
}, 30_000);

test('the closing sheet replaces the open view even while the last closure still reads as the old one', async () => {
  const { app } = await openCopy();
  const old = app.register.lastClosure!;
  act(() => setLag(old));
  await act(async () => { await app.register.actions.startCounting(); });
  await waitFor(() => expect(app.register.session?.status).toBe('counting'));
  expect(screen.getByTestId('closure-panel')).not.toBeNull();
  await act(async () => { await app.register.actions.closeSession({ counted: { cash: 10000 } }); });
  expect(await screen.findByTestId('closure-sheet')).not.toBeNull();
  expect(screen.queryByTestId('closure-panel')).toBeNull();
}, 30_000);

test('Done before the close has printed takes its print away', async () => {
  await setup();
  await openRegister();
  const { print } = spyPrint();
  // Holds the close's print for half a second, and leaves every other timer alone.
  const real = globalThis.setTimeout;
  const held = vi.fn();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
    if (!String(run).includes('printClosure')) return real(run, ms);
    held();
    return real(run, 500);
  }) as typeof setTimeout);
  await closeRegister('100.00');
  await waitFor(() => expect(held).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('closure-done'));
  await pause(700);
  expect(print).not.toHaveBeenCalled();
}, 20_000);

test('a close prints its own closure, never the older one its sheet may start with', async () => {
  const app = await setup();
  await openRegister();
  const printer = spyPrint();
  await closeRegister('100.00');
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(1));
  const older = app.register.lastClosure!;
  await doneAndOpenAgain(app);
  act(() => setLag(older));
  await closeRegister('100.00');
  await pause(300);
  expect(screen.getByTestId('closure-title').textContent).toBe('Closure #1 written');
  expect(printer.print).toHaveBeenCalledTimes(1);
  act(() => setLag(null));
  await waitFor(() => expect(printer.print).toHaveBeenCalledTimes(2));
  expect(printer.documents[1]).toContain('Closure #2');
}, 30_000);

test('the closing sheet adds the drawer up and counts the sales of the session', async () => {
  const app = await setup();
  await openRegister();
  for (const [kind, amount, expected] of [['in', '10.00', '$110.00'], ['out', '20.00', '$90.00']] as const) {
    await openRegisterPanel();
    fireEvent.click(await screen.findByTestId(`register-panel-paid-${kind}`));
    fireEvent.change(await screen.findByTestId('movement-amount'), { target: { value: amount } });
    fireEvent.change(screen.getByTestId('movement-reason'), { target: { value: 'Change' } });
    fireEvent.click(screen.getByTestId('movement-confirm'));
    await waitFor(() => expect(within(screen.getByTestId('register-panel-expected')).getByText(expected)).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('movement-confirm')).toBeNull());
    fireEvent.click(screen.getByTestId('register-panel-dismiss'));
  }
  await payCash();
  await waitFor(() => expect(app.register.salesCount).toBe(1));
  await closeRegister('93.00');
  expect(screen.getByTestId('closure-title').textContent).toBe('Closure #1 written');
  expect(['float', 'cash-sales', 'paid-in', 'paid-out', 'expected', 'counted'].map(key => screen.getByTestId(`closure-ledger-${key}`).textContent)).toEqual([
    'Float$100.00', 'Cash sales$3.00', 'Paid in$10.00', 'Paid out−$20.00', 'Expected$93.00', 'Counted$93.00']);
  expect(screen.getByTestId('closure-session-sales').textContent).toBe('Sales1');
}, 20_000);

test('a closure without sales prints no Sales section', async () => {
  const app = await setup();
  await openRegister();
  await closeRegister('100.00');
  const closure = app.register.lastClosure!;
  app.unmount();
  render(<ClosurePrint closure={closure} storeName={stores[0].name} currency="USD" />);
  const report = within(screen.getByTestId('closure-print-document'));
  expect(report.queryByText('Sales')).toBeNull();
  expect(report.queryByText(/^Period sales:/)).toBeNull();
  expect(report.queryByText(/^Period refunds:/)).toBeNull();
  expect(report.queryByText(/^Transactions:/)).toBeNull();
  expect(report.queryByText(/^Refunds:/)).toBeNull();
  expect(report.queryAllByText(/^Payment method:/)).toHaveLength(0);
  expect(report.getByText('Perpetual sales: $0.00')).not.toBeNull();
  expect(report.getByText('Perpetual refunds: $0.00')).not.toBeNull();
  expect(report.queryByText(/^Approver:/)).toBeNull();
  expect(report.queryByText(/^Cashiers:/)).toBeNull();
  expect(report.queryAllByText(/:\s*$/)).toHaveLength(0);
}, 20_000);

const plainClosure: Closure = {
  id: 'c4', number: 4, session_id: 's4', register_id: 'r1', business_day: '2026-11-10',
  opened_at: '2026-11-10T09:00:00.000Z', closed_at: '2026-11-10T12:30:00.000Z', closed_by: 'u1',
  expected: { cash: 12500, card: 2500 }, counted: { cash: 12400, card: 2500 }, variance: { cash: -100, card: 0 }, till_expected: {},
  period_sales_total_minor: 6500, period_refunds_total_minor: 0, perpetual_sales_total_minor: 6500, perpetual_refunds_total_minor: 0,
  unsynced_count: 0, unsynced_total_minor: 0, software_version: 'test',
  breakdowns: { register_name: 'Front till', transaction_count: 3 }, order_ids: [], movement_ids: [], print_count: 0,
};
/** The printed lines in order, without the time of printing. */
function printedLines(props: Parameters<typeof ClosurePrint>[0]) {
  const { unmount } = render(<ClosurePrint {...props} />);
  const lines = Array.from(screen.getByTestId('closure-print-document').querySelectorAll('*')).filter(node => node.childElementCount === 0)
    .map(node => node.textContent!).filter(line => !line.startsWith('Printed:'));
  unmount();
  return lines;
}

test('a closure prints the payments taken outside a session between its tenders and its sales, and no other line changes', () => {
  const store = { storeName: 'Main Street', currency: 'USD' };
  const [cashAt, cardAt] = ['2026-11-10T08:30:00.000Z', '2026-11-10T08:45:00.000Z'];
  const at = (iso: string) => formatClosureDate(iso, { timezone: 'device', locale: 'en-US' }).datetime;
  const without = printedLines({ ...store, closure: plainClosure });
  const lines = printedLines({ ...store, closure: { ...plainClosure, breakdowns: { ...plainClosure.breakdowns, taken_outside_session: [
    { payment_id: 'p1', sale_id: 'sale-1', method: 'cash', taken_at: cashAt, amount_minor: 1200, counted: true, discarded: false },
    { payment_id: 'p2', sale_id: 'sale-2', method: 'external', taken_at: cardAt, amount_minor: 550, counted: false, discarded: true },
  ] } } });
  const sales = without.indexOf('Sales');
  expect(without.slice(without.indexOf('Tenders'), sales)).toEqual(['Tenders',
    'Cash', 'Expected: $125.00', 'Counted: $124.00', 'Variance: -$1.00', 'Card', 'Expected: $25.00', 'Counted: $25.00', 'Variance: $0.00']);
  expect(lines).toEqual([...without.slice(0, sales),
    'Cash taken outside a session sale-1: $12.00', `Cash — ${at(cashAt)} — Counted in this session`,
    'Payment taken outside a session sale-2: $5.50', `External — ${at(cardAt)} — Not counted in this session; The sale was discarded`,
    ...without.slice(sales)]);
});

test('a closure without payments taken outside a session, and an X report, say nothing of them', () => {
  const session: RegisterSession = {
    id: 's4', register_id: 'r1', store_key: 'store', status: 'open', opened_at_gmt: plainClosure.opened_at, expected_float_minor: 10000, counted_float_minor: 10000,
  } as RegisterSession;
  const store = { storeName: 'Main Street', currency: 'USD' };
  for (const props of [{ ...store, closure: plainClosure }, { ...store, kind: 'x' as const, closure: session, expected: { cash: 12500 } }]) {
    const page = printedLines(props).join('\n');
    expect(page).toContain('Expected: $125.00');
    expect(page).not.toMatch(/outside a session|ounted in this session|The sale was discarded/);
  }
});
