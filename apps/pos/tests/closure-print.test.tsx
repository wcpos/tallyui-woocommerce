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
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';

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

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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

test('the closure sheet prints once with the complete document already in the DOM', async () => {
  await setup();
  await openRegister();
  await closeRegister('100.00');
  const printedDocuments: (HTMLElement | null)[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printedDocuments.push(screen.queryByTestId('closure-print-document'));
  });
  fireEvent.click(screen.getByTestId('closure-print'));
  expect(print).toHaveBeenCalledTimes(1);
  const [printedDocument] = printedDocuments;
  expect(printedDocument).not.toBeNull();
  expect(printedDocument!.textContent).toContain(stores[0].name);
  expect(printedDocument!.textContent).toContain('Closure #1');
  expect(printedDocument!.textContent).toContain('Counted: $100.00');
  expect(printedDocument!.getAttribute('data-print')).toBe('closure');
  await waitFor(() => expect(screen.getByTestId('closure-print').getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(screen.getByTestId('closure-done'));
  await waitFor(() => expect(screen.queryByTestId('closure-print-document')).toBeNull());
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
