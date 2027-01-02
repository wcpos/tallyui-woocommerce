import { EMPTY_CART_TEXT } from './cart-line-helpers';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi, type MockInstance } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen as SaleScreenWithoutHost, type SaleScreenProps } from '../components/sale-screen';
import { parkedCartSchema, parkedCartMigrationStrategies, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { runBeforeLeave } from '../lib/sale/before-leave';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { loadSession, saveCashiers, saveSession, SessionExpiredError } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { parkedTabs, resumeFromList } from './open-orders-helpers';
import { takeCash } from './tender-helpers';
import { CashierSheet } from '../components/cashier-sheet';
import type { SheetRegister } from '../components/cashier-sheet-register';
import { Toaster } from '../components/toaster';
import { dismissToast } from '../lib/toast/toast';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { classesOf } from './classes-of';
import { memoryStorage } from './memory-storage';

function SaleScreen(props: SaleScreenProps) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /><Toaster /></>;
}

// The Cart sets no testID on a line. Each line sits in its own wrapper: the CartLine row first
// (Qty, Item, Price when the cart is wide enough, Total cells), with an Edit quantity of <name> trigger in Qty.
// unitPrice is undefined when the Price column folds away.
function cartLine(name: string) {
  // By its aria-label, not getByRole: a role query re-reads every button's name and is slow inside waitFor.
  let node: HTMLElement | null = screen.getByLabelText(`Edit quantity of ${name}`);
  while (node && !(node.firstElementChild && within(node.firstElementChild as HTMLElement).queryByText(name))) node = node.parentElement;
  if (!node) throw new Error(`No cart line for ${name}`);
  const cells = Array.from(node.firstElementChild!.children);
  // Collapses whitespace as getByText's default normalizer does.
  const text = (cell: Element) => cell.textContent!.replace(/\s+/g, ' ').trim();
  return {
    quantity: text(cells[0]),
    unitPrice: cells.length === 4 ? text(cells[2].lastElementChild!) : undefined,
    total: text(cells[cells.length - 1]),
  };
}

addRxPlugin(RxDBMigrationSchemaPlugin);

const props: SaleScreenProps = {
  storeSettings: noTaxSettings,
  connector: createWooCommerceConnector(), currency: stores[0].currency, products,
  storeName: stores[0].name, cashierName: 'Paul', cashierRef: '2',
  status: 'ready', onSignOut: () => {},
  cashiers: [{ uuid: 'b', name: 'Sam' }], heldCartKey: 'held-test',
  onSwitchCashier: async () => null,
};

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
});

// Browse by now opens on category tiles; these tests drive the flat product grid, so they browse All products.
beforeEach(() => { localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' })); });

afterEach(() => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function withParkedCarts(run: (parkedCarts: ParkedCartCollection) => Promise<void>) {
  const db = await createRxDatabase({
    name: `cashier_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }),
  });
  try {
    const { parked_carts: parkedCarts } = await db.addCollections<{ parked_carts: ParkedCartCollection }>({
      parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies },
    });
    await run(parkedCarts);
  } finally {
    cleanup();
    await db.remove();
  }
}

test('the sheet lists the other cashiers and switches to the chosen one', async () => {
  await withParkedCarts(async parkedCarts => {
    const onSwitchCashier = vi.fn(async () => null);
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onSwitchCashier={onSwitchCashier} />);
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    expect(within(screen.getByTestId('user-sheet-user-b')).getByText('Sam')).not.toBeNull();
    expect(screen.getByTestId('user-sheet-user-b-avatar').textContent).toBe('SA');
    expect(within(screen.getByTestId('user-sheet')).queryByText(/Switch to/)).toBeNull();
    fireEvent.click(screen.getByTestId('user-sheet-user-b'));
    fireEvent.click(screen.getByTestId('switch-confirm-confirm'));
    await waitFor(() => expect(onSwitchCashier).toHaveBeenCalledWith('b'));
    expect(screen.queryByTestId('user-sheet')).toBeNull();
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
});

test('Remove in the sheet asks first, then removes the chosen cashier', async () => {
  await withParkedCarts(async parkedCarts => {
    const onRemoveCashier = vi.fn();
    const onSwitchCashier = vi.fn(async () => null);
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onRemoveCashier={onRemoveCashier} onSwitchCashier={onSwitchCashier} />);
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-remove-b'));
    expect(screen.getByText('Remove Sam')).not.toBeNull();
    expect(screen.getByText('Are you sure you want to remove this user? Removing a user from the POS will not affect any data on the server.')).not.toBeNull();
    expect(onRemoveCashier).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('user-sheet-remove-confirm'));
    expect(onRemoveCashier).toHaveBeenCalledExactlyOnceWith('b');
    expect(onSwitchCashier).not.toHaveBeenCalled();
    expect(screen.getByTestId('user-sheet')).not.toBeNull();
    expect(screen.queryByTestId('user-sheet-remove-confirm')).toBeNull();
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
});

test('cancelling a remove keeps the cashier', async () => {
  await withParkedCarts(async parkedCarts => {
    const onRemoveCashier = vi.fn();
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onRemoveCashier={onRemoveCashier} />);
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-remove-b'));
    fireEvent.click(screen.getByTestId('user-sheet-remove-cancel'));
    expect(onRemoveCashier).not.toHaveBeenCalled();
    expect(screen.queryByText('Are you sure you want to remove this user? Removing a user from the POS will not affect any data on the server.')).toBeNull();
    expect(screen.getByTestId('user-sheet-user-b')).not.toBeNull();
  });
});

test('without onRemoveCashier the sheet shows no remove button', async () => {
  await withParkedCarts(async parkedCarts => {
    render(<SaleScreen {...props} parkedCarts={parkedCarts} />);
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    expect(screen.queryByTestId('user-sheet-remove-b')).toBeNull();
  });
});

const FAILED = 'Could not switch cashier. Check the connection and try again.';
const CHANGED = 'The sale changed while it was being parked. Try again.';
const openTab = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab', { selected: true })[0].getAttribute('data-testid');
function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

// The till for whoever is signed in, wired to the real SessionProvider as app/catalogue.tsx does. `switches` keeps every switch's answer.
function Till({ switches, ...rest }: Partial<SaleScreenProps> & { switches: Promise<string | null>[] }) {
  const { session, cashiers, switchCashier, startAddCashier, leaveAndSignOut, removeCashier } = useSession();
  if (!session) return null;
  const uuid = session.tokens.user.uuid;
  return <SaleScreen {...props} {...rest} heldCartKey={uuid === 'a' ? 'held-test' : `held-${uuid}`} onAddCashier={startAddCashier}
    onSignOut={leaveAndSignOut} onRemoveCashier={removeCashier} cashiers={cashiers.map(c => ({ uuid: c.tokens.user.uuid, name: c.tokens.user.displayName }))}
    onSwitchCashier={to => {
      const answer = switchCashier(to).catch(error => error instanceof SessionExpiredError ? "Sam's sign-in has expired." : FAILED);
      switches.push(answer);
      return answer;
    }} />;
}
const pressInSheet = (testID: string) => {
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  fireEvent.click(screen.getByTestId(testID));
};
interface TestTill {
  parkedCarts: ParkedCartCollection; insert: MockInstance<ParkedCartCollection['insert']>;
  askSwitch(uuid: string): Promise<void>;
  /** Answers the first switch's renewal, or the one at `at`; resolves that switch's own answer: null, the cashier changed or nothing was done. */
  answer(failure?: string, at?: number): Promise<string | null>;
  /** The product names of every parked sale. */
  parkedLines(): Promise<string[][]>;
  /** The next copy is stored once the returned function is called, or refused with the failure it is given. */
  holdInsert(): (failure?: string) => void;
}
const signedIn = () => loadSession()?.tokens.user.uuid;
// The dev store's Cap: one variation, Size Any, so a tap opens the variation chooser (variation-picker.test.tsx).
const capAttributes = [{ name: 'Size', options: ['S', 'L'] }, { name: 'Colour', options: ['Black'] }]
  .map((attribute, position) => ({ id: 0, position, visible: true, variation: true, ...attribute }));
const cap = { ...products[2], id: 119, name: 'Cap', sku: 'MER-CAP', variations: [120], attributes: capAttributes, variation_docs: [
  { ...variations.documents[0].payload, id: 120, name: 'Cap', sku: 'MER-CAP-BLK', global_unique_id: '', attributes: [{ id: 0, name: 'Colour', slug: 'colour', option: 'Black' }] }] };

// Paul's till with Sam and Kim saved. Their tokens are due, so a switch waits for the store's answer to /auth/refresh.
async function withTill(product: string | null, run: (till: TestTill) => Promise<void>) {
  await withParkedCarts(async parkedCarts => {
    const renewals: ((status: number) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn((url: unknown) => String(url).endsWith('/auth/refresh') ? new Promise(resolve => {
      renewals.push(status => resolve(new Response(JSON.stringify({ access_token: 'renewed', expires_in: 3600 }), { status })));
    }) : Promise.reject(new TypeError('offline'))));
    const home = `https://shop.example/${crypto.randomUUID()}`;
    const site = { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` };
    const cashier = (id: number, uuid: string, displayName: string, expiresAt: number) =>
      ({ site, tokens: { accessToken: 'test', refreshToken: 'test', expiresAt, user: { id, uuid, displayName } } });
    saveSession(cashier(2, 'a', 'Paul', 2000000000));
    saveCashiers({ [home]: [cashier(3, 'b', 'Sam', 0), cashier(4, 'c', 'Kim', 0)] });
    const switches: Promise<string | null>[] = [];
    render(<SessionProvider><OutboxProvider transportFor={() => ({ send: async () => ({ kind: 'retry', reason: 'network' }) })} storage={getRxStorageMemory()}>
      <OrderStoreReady /><Till parkedCarts={parkedCarts} switches={switches} products={[products[0], products[1], { ...products[2], variation_docs: [] }, cap]} />
    </OutboxProvider></SessionProvider>);
    await screen.findByText('Order store ready');
    if (product) fireEvent.click(screen.getByText(product));
    const store = parkedCarts.insert.bind(parkedCarts);
    const insert = vi.spyOn(parkedCarts, 'insert');
    await run({ parkedCarts, insert,
      askSwitch: async uuid => {
        pressInSheet(`user-sheet-user-${uuid}`);
        await act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
      },
      answer: async (failure, at = 0) => {
        // The switch is awaited outside act: a press made while an act is pending is not drawn, and tests press while a switch waits.
        await act(async () => { renewals[at](failure ? 500 : 200); });
        const said = await switches[at];
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        return said;
      },
      parkedLines: async () => (await parkedCarts.find().exec()).map(doc => doc.toJSON().lines.map(line => line.name)),
      holdInsert: () => {
        let go!: (failure?: string) => void;
        const gate = new Promise<string | undefined>(resolve => { go = resolve; });
        insert.mockImplementationOnce(async cart => {
          const failure = await gate;
          if (failure) throw new Error(failure);
          return store(cart);
        });
        return go;
      },
    });
    expect(screen.queryByText(/Switching cashier…/)).toBeNull();
  });
}
/** A till with a switch to Sam asked for, whose renewal waits for `answer`. */
async function withWaitingSwitch(product: string | null, run: (till: TestTill) => Promise<void>) {
  await withTill(product, async till => {
    await till.askSwitch('b');
    expect(screen.getByText('Switching cashier…')).not.toBeNull();
    expect(till.insert).not.toHaveBeenCalled();
    await run(till);
  });
}
async function payEspresso() {
  fireEvent.click(screen.getByTestId('cart-checkout'));
  await takeCash(300);
  await screen.findByTestId('receipt-order');
}

test('R1: a switch keeps the sale open until the renewal works, then parks it once under the held-cart key', async () => {
  await withWaitingSwitch('Espresso', async ({ parkedCarts, insert, answer }) => {
    expect(cartLine('Espresso').quantity).toBe('1');
    expect(localStorage.getItem('held-test')).toBeNull();
    expect(await answer()).toBeNull();
    expect(insert).toHaveBeenCalledTimes(1);
    const docs = await parkedCarts.find().exec();
    expect(docs.map(doc => doc.toJSON())).toMatchObject([{ lines: [{ name: 'Espresso', quantity: 1 }] }]);
    expect(localStorage.getItem('held-test')).toBe(docs[0].id);
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  });
}, 20_000);

test('R2: a failed switch says so and never touched the sale', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer }) => {
    const order = openTab();
    expect(await answer(FAILED)).toBe(FAILED);
    expect(screen.getByText(FAILED)).not.toBeNull();
    expect(openTab()).toBe(order);
    expect(cartLine('Espresso').quantity).toBe('1');
    expect(insert).not.toHaveBeenCalled();
    expect(localStorage.getItem('held-test')).toBeNull();
  });
}, 20_000);

test('R3: a sale paid while the switch waits stays paid when it fails', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer }) => {
    await payEspresso();
    expect(await answer(FAILED)).toBe(FAILED);
    expect(screen.getByText(FAILED)).not.toBeNull();
    expect(screen.getByTestId('receipt-order')).not.toBeNull();
    expect(insert).not.toHaveBeenCalled();
  });
}, 20_000);

test('R4: a new sale rung up after the paid one is what a switch parks', async () => {
  await withWaitingSwitch('Espresso', async ({ parkedCarts, answer }) => {
    await payEspresso();
    fireEvent.click(screen.getByRole('button', { name: 'New sale' }));
    fireEvent.click(screen.getByText('Cold Brew'));
    expect(await answer()).toBeNull();
    const docs = await parkedCarts.find().exec();
    expect(docs.map(doc => doc.toJSON().lines.map(line => line.name))).toEqual([['Cold Brew']]);
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  });
}, 20_000);

test('R5: a payment under way when the renewal works keeps the cashier', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer }) => {
    fireEvent.click(screen.getByTestId('cart-checkout'));
    expect(await answer()).toBe('Finish or cancel the payment first.');
    expect(screen.getByTestId('checkout-keypad')).not.toBeNull();
    expect(insert).not.toHaveBeenCalled();
    // The refusal is a toast: it is still up once the cashier is back at the cart.
    fireEvent.click(screen.getByTestId('checkout-close'));
    expect(await screen.findByText('Finish or cancel the payment first.')).not.toBeNull();
    expect(cartLine('Espresso').quantity).toBe('1');
  });
}, 20_000);

test('R6: a sale that cannot be stored keeps the cashier and stays open', async () => {
  await withWaitingSwitch('Espresso', async ({ parkedCarts, insert, answer }) => {
    insert.mockRejectedValueOnce(new Error('disk full'));
    expect(await answer()).toBe('disk full');
    expect(screen.getByText('disk full')).not.toBeNull();
    expect(cartLine('Espresso').quantity).toBe('1');
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
}, 20_000);

test('R7: a switch with an empty cart parks nothing', async () => {
  await withWaitingSwitch(null, async ({ insert, answer }) => {
    expect(await answer()).toBeNull();
    expect(insert).not.toHaveBeenCalled();
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  });
}, 20_000);

test('S1: signing out while a switch waits parks the sale once, and the renewal then does nothing', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer, parkedLines }) => {
    pressInSheet('user-sheet-sign-out');
    await act(async () => {});
    await waitFor(() => expect(signedIn()).toBeUndefined());
    expect(await answer()).toBeNull();
    expect(signedIn()).toBeUndefined();
    expect(screen.queryByTestId('cart-pane')).toBeNull();
    expect(insert).toHaveBeenCalledTimes(1);
    expect(await parkedLines()).toEqual([['Espresso']]);
    expect(insert.mock.calls[0][0]).toMatchObject({ id: localStorage.getItem('held-test') });
  });
}, 20_000);

test('S2: signing out parks the open sale under the held-cart key', async () => {
  await withTill('Espresso', async ({ insert, parkedLines }) => {
    pressInSheet('user-sheet-sign-out');
    await act(async () => {});
    await waitFor(() => expect(signedIn()).toBeUndefined());
    expect(screen.queryByTestId('cart-pane')).toBeNull();
    expect(await parkedLines()).toEqual([['Espresso']]);
    expect(insert.mock.calls[0][0]).toMatchObject({ id: localStorage.getItem('held-test') });
  });
}, 20_000);

test('S3: a sale that cannot be stored keeps the cashier signed in and stays open', async () => {
  await withTill('Espresso', async ({ insert, parkedLines }) => {
    const order = openTab();
    insert.mockRejectedValueOnce(new Error('disk full'));
    pressInSheet('user-sheet-sign-out');
    await act(async () => {});
    expect(await screen.findByText('disk full')).not.toBeNull();
    expect(signedIn()).toBe('a');
    expect(openTab()).toBe(order);
    expect(cartLine('Espresso').quantity).toBe('1');
    expect(await parkedLines()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
}, 20_000);

test.each([['S4: over the receipt of a paid sale', 'Espresso'], ['S5: with an empty cart', null]])('%s signing out parks nothing', async (_name, product) => {
  await withTill(product, async ({ insert, parkedLines }) => {
    if (product) await payEspresso();
    pressInSheet('user-sheet-sign-out');
    await act(async () => {});
    await waitFor(() => expect(signedIn()).toBeUndefined());
    expect(screen.queryByTestId('cart-pane')).toBeNull();
    expect(insert).not.toHaveBeenCalled();
    expect(await parkedLines()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
}, 20_000);

test('T1: a switch to Kim asked for while the sale is stored for Sam wins, and the sale is parked once', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, askSwitch, answer, holdInsert, parkedLines }) => {
    const store = holdInsert();
    const first = answer();
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    await askSwitch('c');
    const second = answer(undefined, 1);
    store();
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(signedIn()).toBe('c');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(await parkedLines()).toEqual([['Espresso']]);
    expect(insert.mock.calls[0][0]).toMatchObject({ id: localStorage.getItem('held-test') });
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });
}, 20_000);

test('T2: a cashier removed while the switch to them waits is not switched to, and the line goes', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer }) => {
    const order = openTab();
    pressInSheet('user-sheet-remove-b');
    fireEvent.click(screen.getByTestId('user-sheet-remove-confirm'));
    expect(await answer()).toBeNull();
    expect(signedIn()).toBe('a');
    expect(screen.queryByText(/Switching cashier…/)).toBeNull();
    expect(openTab()).toBe(order);
    expect(cartLine('Espresso').quantity).toBe('1');
    expect(insert).not.toHaveBeenCalled();
  });
}, 20_000);

test('T4: a checkout opened while the sale is stored for a switch stays open, and no copy is left', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer, holdInsert, parkedLines }) => {
    const order = openTab();
    const store = holdInsert();
    const ended = answer();
    await waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('cart-checkout'));
    store();
    expect(await ended).toBe(CHANGED);
    expect(screen.getByTestId('checkout-keypad')).not.toBeNull();
    expect(signedIn()).toBe('a');
    expect(await parkedLines()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
    // As in R5, the toast is still up once the cashier is back at the cart.
    fireEvent.click(screen.getByTestId('checkout-close'));
    expect(await screen.findByText(CHANGED)).not.toBeNull();
    expect(openTab()).toBe(order);
    expect(cartLine('Espresso').quantity).toBe('1');
  });
}, 20_000);

test('T5: a product added while the switch waits keeps the waiting line and is parked with the sale', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer, parkedLines }) => {
    fireEvent.click(screen.getByText('Cold Brew'));
    expect(cartLine('Cold Brew').quantity).toBe('1');
    expect(screen.getByText('Switching cashier…')).not.toBeNull();
    expect(await answer()).toBeNull();
    expect(signedIn()).toBe('b');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(await parkedLines()).toEqual([['Espresso', 'Cold Brew']]);
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  });
}, 20_000);

test('T6: Another account pressed while a switch waits parks the sale once, and the switch does nothing', async () => {
  await withWaitingSwitch('Espresso', async ({ insert, answer, parkedLines }) => {
    const assign = vi.fn();
    vi.stubGlobal('window', new Proxy(window, {
      get: (target, key) => key === 'location' ? { ...target.location, assign } : Reflect.get(target, key),
    }));
    pressInSheet('user-sheet-another-account');
    await act(async () => {});
    expect(screen.queryByText(/Switching cashier…/)).toBeNull();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(await answer()).toBeNull();
    expect(signedIn()).toBe('a');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(await parkedLines()).toEqual([['Espresso']]);
    expect(insert.mock.calls[0][0]).toMatchObject({ id: localStorage.getItem('held-test') });
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
  });
}, 20_000);

/** The refusal is on the screen once, and not twice in one line; Paul is still signed in, his sale open and not parked. */
async function expectRefusedOnce({ insert, parkedLines }: TestTill, order: string | null) {
  await waitFor(() => expect(screen.getAllByText(/disk full/).map(line => line.textContent)).toEqual(['disk full']));
  expect(signedIn()).toBe('a');
  expect(openTab()).toBe(order);
  expect(cartLine('Espresso').quantity).toBe('1');
  expect(insert).toHaveBeenCalledTimes(1);
  expect(await parkedLines()).toEqual([]);
  expect(localStorage.getItem('held-test')).toBeNull();
}

test.each([
  ['Sam removed after the renewal', 'after'], ['Sam removed before the renewal', 'before'], ['Sam still saved', 'never'],
])('U1: a sign-out overtaken by a switch, %s: the refused parking is said once', async (_name, removed) => {
  await withTill('Espresso', async till => {
    const order = openTab();
    const remove = () => { pressInSheet('user-sheet-remove-b'); fireEvent.click(screen.getByTestId('user-sheet-remove-confirm')); };
    const store = till.holdInsert();
    pressInSheet('user-sheet-sign-out');
    await waitFor(() => expect(till.insert).toHaveBeenCalledTimes(1));
    await till.askSwitch('b');
    if (removed === 'before') remove();
    const ended = till.answer();
    // Time for the renewed switch to join the parking under way.
    await new Promise(resolve => setTimeout(resolve, 20));
    if (removed === 'after') remove();
    store('disk full');
    expect(await ended).toBe(removed === 'before' ? null : 'disk full');
    await expectRefusedOnce(till, order);
  });
}, 20_000);

test('U2: a sign-out asked for while the switch parks the sale: the refused parking is said once', async () => {
  await withWaitingSwitch('Espresso', async till => {
    const order = openTab();
    const store = till.holdInsert();
    const ended = till.answer();
    await waitFor(() => expect(till.insert).toHaveBeenCalledTimes(1));
    pressInSheet('user-sheet-sign-out');
    store('disk full');
    expect(await ended).toBe('disk full');
    await expectRefusedOnce(till, order);
  });
}, 20_000);

test('U7: a refused sign-out is a toast, and the open variation chooser keeps its pick', async () => {
  await withTill('Espresso', async till => {
    const order = openTab();
    fireEvent.click(screen.getByText('Cap'));
    fireEvent.click(within(screen.getByTestId('variation-picker')).getByText('L'));
    till.insert.mockRejectedValueOnce(new Error('disk full'));
    pressInSheet('user-sheet-sign-out');
    await act(async () => {});
    await expectRefusedOnce(till, order);
    const chooser = screen.getByTestId('variation-picker');
    expect(within(screen.getByTestId('warning-toast')).getByText('disk full')).not.toBeNull();
    expect(within(chooser).getByTestId('variation-popover-add-to-cart')).not.toBeNull();
  });
}, 20_000);

// A phone keeps both panes mounted, each with the waiting line, and shows one of them.
test.each([['wide', 900, 1], ['phone', 400, 2]])('a message that appears while the switch waits is a toast beside the waiting line, and the answer is a second toast (%s)', async (_name, width, panes) => {
  await withWaitingSwitch('Espresso', async ({ answer }) => {
    vi.mocked(ReactNative.useWindowDimensions).mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
    // A toast does not redraw the till: the added product does, and brings the new width in.
    fireEvent.click(screen.getByText('Cold Brew'));
    fireEvent.click(screen.getByText('T-Shirt'));
    expect(within(screen.getByTestId('warning-toast')).getByText('T-Shirt has no options to sell')).not.toBeNull();
    expect(screen.getAllByText('Switching cashier…')).toHaveLength(panes);
    expect(await answer(FAILED)).toBe(FAILED);
    expect(warnings()).toEqual([FAILED, 'T-Shirt has no options to sell']);
    expect(screen.getAllByText(FAILED)).toHaveLength(1);
  });
}, 20_000);

const LOST = 'Espresso is no longer in the catalogue.';
/** The text of every warning toast, the newest first. */
const warnings = () => screen.queryAllByTestId('warning-toast').map(item => within(item).getByText(/\w/).textContent);
/** A parked Espresso has left the catalogue and is resumed while a switch to Sam waits; `refuse` answers the last ask. */
async function withResumedLoss() {
  let answer!: (message: string) => void;
  const ask = () => new Promise<string | null>(resolve => { answer = resolve; });
  const till = { ...props, onSwitchCashier: ask, onAddCashier: ask, onSignOut: ask };
  const view = render(<SaleScreen {...till} />);
  fireEvent.click(screen.getByText('Espresso'));
  await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
  view.rerender(<SaleScreen {...till} products={products.slice(1)} />);
  await askSam();
  await resumeFromList();
  await waitFor(() => expect(warnings()).toEqual([LOST]));
  return (message: string) => act(async () => { answer(message); });
}
async function askSam() {
  pressInSheet('user-sheet-user-b');
  await act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
}

test('a refused switch leaves what the resumed sale lost on the screen, in a toast of its own', async () => {
  const refuse = await withResumedLoss();
  await refuse(FAILED);
  expect(warnings()).toEqual([FAILED, LOST]);
}, 20_000);

test.each([
  ['a new switch', askSam], ['Another account', async () => pressInSheet('user-sheet-another-account')],
  ['Sign out', async () => pressInSheet('user-sheet-sign-out')],
])('%s closes an older answer and not the warning, and the same refusal again is said once', async (_name, ask) => {
  const refuse = await withResumedLoss();
  await refuse(FAILED);
  await ask();
  expect(warnings()).toEqual([LOST]);
  await refuse(FAILED);
  expect(warnings()).toEqual([FAILED, LOST]);
}, 20_000);

test('a held cart comes back when its cashier\'s screen mounts once the catalogue is ready', async () => {
  await withParkedCarts(async parkedCarts => {
    const cart = await parkedCarts.insert({
      id: crypto.randomUUID(), parkedAt: new Date().toISOString(), itemCount: 2, totalMinor: 600,
      lines: [{ productId: '80', variantId: '80', name: 'Espresso', quantity: 2, discounts: [] }], orderDiscounts: [],
    });
    localStorage.setItem('held-test', cart.id);
    const view = render(<SaleScreen {...props} parkedCarts={parkedCarts} status="syncing" />);
    await waitFor(() => expect(parkedTabs()).toHaveLength(1));
    expect(screen.queryByLabelText('Edit quantity of Espresso')).toBeNull();
    expect(localStorage.getItem('held-test')).toBe(cart.id);
    expect(await parkedCarts.find().exec()).toHaveLength(1);
    view.rerender(<SaleScreen {...props} parkedCarts={parkedCarts} status="ready" />);
    await waitFor(() => expect(cartLine('Espresso')).toEqual({ quantity: '2', unitPrice: '$3.00', total: '$6.00' }));
    expect(await parkedCarts.find().exec()).toEqual([]);
    expect(localStorage.getItem('held-test')).toBeNull();
  });
}, 20_000);

test('Another account holds the cart and starts the sign-in', async () => {
  await withParkedCarts(async parkedCarts => {
    // As the session provider does: the handler first, then the sign-in.
    const onAddCashier = vi.fn(() => runBeforeLeave());
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onAddCashier={onAddCashier} />);
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-another-account'));
    await waitFor(() => expect(onAddCashier).toHaveBeenCalledTimes(1));
    await act(async () => { expect(await onAddCashier.mock.results[0].value).toBeNull(); });
    const docs = await parkedCarts.find().exec();
    expect(docs).toHaveLength(1);
    expect(docs[0].toJSON()).toMatchObject({ lines: [{ name: 'Espresso', quantity: 1 }] });
    expect(localStorage.getItem('held-test')).toBe(docs[0].id);
    expect(screen.queryByTestId('user-sheet')).toBeNull();
  });
});

// v2 user-sheet.tsx:498,694-700: the bar never holds the avatar; the sheet itself says why its actions are held.
test('in the tender stage the bar shows no reason and the sheet opens with the hold notice', async () => {
  await withParkedCarts(async parkedCarts => {
    render(<SaleScreen {...props} parkedCarts={parkedCarts} />);
    fireEvent.click(screen.getByText('Espresso'));
    // At 900px the cart is already open alongside the catalogue.
    fireEvent.click(screen.getByTestId('cart-checkout'));
    const button = screen.getByTestId('register-bar-avatar');
    expect(button.getAttribute('aria-disabled') === 'true' || button.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText('Finish or cancel the payment first.')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByTestId('user-sheet')).not.toBeNull();
    expect(screen.getByTestId('user-sheet-hold').textContent).toBe('Finish the payment first');
  });
});

test('Sign out in the sheet calls onSignOut', async () => {
  await withParkedCarts(async parkedCarts => {
    const onSignOut = vi.fn();
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onSignOut={onSignOut} />);
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('user-sheet')).toBeNull();
  });
});

test('without onSwitchCashier the header keeps the cashier name and Sign out button', async () => {
  await withParkedCarts(async parkedCarts => {
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onSwitchCashier={undefined} />);
    expect(screen.getByText('Cashier: Paul')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).not.toBeNull();
    expect(screen.queryByTestId('register-bar-avatar')).toBeNull();
  });
});

// v2's sheet layout (monorepo packages/core/src/screens/main/pos/cart/user-sheet.tsx): × and avatar in the header,
// a quiet + row under the caption, the WordPress Admin link with its glyph, Sign out and Close in the footer.
function openSheet(extra: Partial<Parameters<typeof CashierSheet>[0]> = {}, status: OnlineStatus = 'online-website-available') {
  const handlers = { onAddAnother: vi.fn(), onSignOut: vi.fn() };
  const sheet = (props: typeof extra) => <OnlineStatusContext.Provider value={{ status }}>
    <CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} {...handlers} {...props} /><PortalHost />
  </OnlineStatusContext.Provider>;
  const { rerender } = render(sheet(extra));
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  return { ...handlers, change: (props: typeof extra) => rerender(sheet(props)) };
}

test.each(['user-sheet-close-x', 'user-sheet-close'])('%s closes the sheet', testID => {
  openSheet();
  expect(screen.getByTestId('user-sheet-avatar').textContent).toBe('BR');
  expect(screen.getByTestId('user-sheet-close-x').getAttribute('aria-label')).toBe('Close');
  fireEvent.click(screen.getByTestId(testID));
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

test('Another account is a quiet + row, not a filled button', () => {
  const { onAddAnother } = openSheet();
  const row = screen.getByTestId('user-sheet-another-account');
  expect(row.textContent).toBe('Another account…');
  expect(within(row).getByTestId('user-sheet-another-account-icon')).not.toBeNull();
  expect(classesOf('user-sheet-another-account')).toEqual(expect.arrayContaining(['min-h-11', 'px-2.5', 'web:hover:bg-accent']));
  expect(classesOf('user-sheet-another-account')).not.toContain('bg-primary');
  fireEvent.click(row);
  expect(onAddAnother).toHaveBeenCalledTimes(1);
});

test.each(['offline', 'online-website-unavailable'] as const)('Another account… is hidden while the till is offline, as v2 (user-sheet.tsx:720-722)', status => {
  openSheet({}, status);
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-another-account')).toBeNull();
  expect(screen.queryByText('Another account…')).toBeNull();
});

test('Another account… shows while the till is online', () => {
  openSheet({}, 'online-website-available');
  expect(screen.getByTestId('user-sheet-another-account').textContent).toBe('Another account…');
});

test('Sign out is an outline button with the red border, in the footer beside Close', () => {
  const { onSignOut } = openSheet();
  const signOut = screen.getByTestId('user-sheet-sign-out');
  expect(signOut.parentElement!.getAttribute('data-testid')).toBe('user-sheet-footer');
  expect(within(screen.getByTestId('user-sheet-footer')).getByTestId('user-sheet-close')).not.toBeNull();
  // The outline variant keeps its 1 px `border`; the destructive variant has none and a red fill.
  expect(classesOf('user-sheet-sign-out')).toEqual(expect.arrayContaining(['border', 'border-destructive', 'bg-card']));
  expect(classesOf('user-sheet-sign-out')).not.toContain('bg-destructive');
  fireEvent.click(signOut);
  expect(onSignOut).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

test('the WordPress Admin link carries its open-external glyph, and is hidden without adminUrl', () => {
  openSheet({ adminUrl: 'https://shop.example/wp-admin' });
  const link = screen.getByTestId('user-sheet-wp-admin');
  expect(link.textContent).toBe('WordPress Admin');
  expect(within(link).getByTestId('user-sheet-wp-admin-icon')).not.toBeNull();
  cleanup();
  openSheet();
  expect(screen.queryByTestId('user-sheet-wp-admin')).toBeNull();
  expect(screen.queryByTestId('user-sheet-foot')).toBeNull();
});

// v2's CashierEntry (cashier-entry/index.tsx:91-101): `wash="accent"` is a press and hover wash, never a fill.
test("the bar's avatar sits on the bar, with no accent fill", () => {
  render(<CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} onAddAnother={() => {}} onSignOut={() => {}} />);
  expect(classesOf('register-bar-avatar')).not.toContain('bg-accent');
  expect(classesOf('register-bar-avatar-initials')).toEqual(expect.arrayContaining(['size-5', 'bg-primary']));
});

// v2's sheet and drawer door (dialog/index.tsx:199; user-sheet.tsx:143-158,199-218): the sheet on bg-card, the door with
// no fill of its own but a border, the register glyph, the opener's sm initials avatar, and the verbs in the foreground.
test('the sheet is on the card surface and the drawer door is drawn as v2 draws it', () => {
  const onOpenDrawer = vi.fn();
  openSheet({ drawer: { figure: '$50.00', verbs: 'Pay in · Pay out · Close register', opener: 'opened 09:00 by', openerName: 'Sam Lee' }, onOpenDrawer });
  expect(classesOf('user-sheet')).toContain('bg-card');
  expect(classesOf('user-sheet')).not.toContain('bg-background');
  expect(classesOf('user-sheet-drawer')).toEqual(expect.arrayContaining(['rounded-lg', 'border', 'border-border', 'active:bg-accent']));
  expect(classesOf('user-sheet-drawer').filter(name => /^bg-/.test(name))).toEqual([]);
  expect(within(screen.getByTestId('user-sheet-drawer')).getByTestId('user-sheet-drawer-icon')).not.toBeNull();
  const opener = screen.getByTestId('user-sheet-drawer-opener');
  // v2's opener line stops at "by" (user-sheet.tsx:143-158); the avatar carries the name for a screen reader.
  expect(opener.textContent).toBe('opened 09:00 by');
  const avatar = screen.getByTestId('user-sheet-drawer-opener-avatar');
  expect(avatar.textContent).toBe('SL');
  expect(avatar.getAttribute('aria-label')).toBe('Sam Lee');
  expect(avatar.parentElement).toBe(opener.parentElement);
  expect(classesOf('user-sheet-drawer-opener-avatar')).toEqual(expect.arrayContaining(['size-7', 'rounded-full', 'bg-primary']));
  expect(screen.getByTestId('user-sheet-drawer-verbs-text').textContent).toBe('Pay in · Pay out · Close register');
  expect(classesOf('user-sheet-drawer-verbs-text')).toContain('text-foreground');
  expect(classesOf('user-sheet-drawer-verbs-text')).not.toContain('text-primary');
  fireEvent.click(screen.getByTestId('user-sheet-drawer'));
  expect(onOpenDrawer).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

// v2's insets and ranks (dialog/index.tsx:243,277 `py-1`; user-sheet.tsx:679,685-686,702,209; text/ladder.ts:14;
// amount-figure/index.tsx:20): content 16 px in, flush sections, a 28 px band, muted `key` labels and `tile` figures.
test("the sheet's content, labels and figure take v2's inset, ranks and gaps", () => {
  openSheet({ drawer: { figure: '$50.00', verbs: 'Pay in · Pay out · Close register', opener: 'opened 09:00 by', openerName: 'Sam Lee' },
    onOpenDrawer: () => {}, adminUrl: 'https://shop.example/wp-admin' });
  expect(classesOf('user-sheet')).toContain('px-4');
  expect(classesOf('user-sheet-foot')).toContain('-mx-4');
  expect(classesOf('user-sheet-footer')).toContain('-mx-4');
  expect(classesOf('user-sheet-body')).toContain('gap-0');
  expect(classesOf('user-sheet-body')).not.toContain('gap-4');
  expect(classesOf('user-sheet-body')).toContain('py-1');
  expect(classesOf('user-sheet-switch-band')).toEqual(expect.arrayContaining(['mt-2', 'h-7']));
  expect(classesOf('user-sheet-drawer-label')).toEqual(expect.arrayContaining(['text-sm', 'text-muted-foreground']));
  expect(classesOf('user-sheet-drawer-label')).not.toContain('font-medium');
  expect(classesOf('user-sheet-drawer-figure')).toEqual(expect.arrayContaining(['text-xl', 'font-bold', 'tabular-nums']));
  expect(classesOf('user-sheet-drawer-figure')).not.toContain('text-lg');
});

// v2's DialogContent `py-4` (dialog/index.tsx:199), kept by the user sheet (user-sheet.tsx:632): 16 px top and bottom.
test("the sheet's content pads v2's 16 px top and bottom, not the dialog's 24", () => {
  openSheet();
  const classes = classesOf('user-sheet');
  // The merged list (the dialog's own `fixed … p-6` first, then the sheet's): the last vertical padding class wins.
  expect(classes).toEqual(expect.arrayContaining(['fixed', 'p-6']));
  const vertical = classes.filter(name => /^p[ytb]?-/.test(name));
  expect(vertical.at(-1)).toBe('py-4');
  expect(classes.filter(name => /^p[ytb]-6$/.test(name))).toEqual([]);
});

test('an opener with no name shows no avatar', () => {
  openSheet({ drawer: { figure: '$50.00', verbs: 'Pay in · Pay out · Close register', opener: 'opened 09:00' }, onOpenDrawer: () => {} });
  expect(screen.getByTestId('user-sheet-drawer-opener').textContent).toBe('opened 09:00');
  expect(screen.queryByTestId('user-sheet-drawer-opener-avatar')).toBeNull();
});

test('with the register open, Sign out asks first and does not sign out', () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) };
  const { onSignOut } = openSheet({ openRegister });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(screen.getByText(openRegister.title)).not.toBeNull();
  expect(screen.getByText('A till left open stays open for the next cashier. The closure records who closed it.')).not.toBeNull();
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

test('Sign out anyway signs out once', () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) };
  const { onSignOut } = openSheet({ openRegister });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  fireEvent.click(screen.getByTestId('sign-out-confirm-anyway'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
  expect(openRegister.onClose).not.toHaveBeenCalled();
  expect(screen.queryByTestId('user-sheet')).toBeNull();
  expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
});

test('Cancel on the sign-out question calls neither and keeps the sheet', () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) };
  const { onSignOut } = openSheet({ openRegister });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  fireEvent.click(screen.getByTestId('sign-out-confirm-cancel'));
  expect(onSignOut).not.toHaveBeenCalled();
  expect(openRegister.onClose).not.toHaveBeenCalled();
  expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

test('Close register starts the close and does not sign out', async () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) };
  const { onSignOut } = openSheet({ openRegister });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  fireEvent.click(screen.getByTestId('sign-out-confirm-close-register'));
  expect(openRegister.onClose).toHaveBeenCalledTimes(1);
  expect(onSignOut).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByTestId('user-sheet')).toBeNull());
});

test('a Close register that could not start keeps the sheet', async () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => false) };
  const { onSignOut } = openSheet({ openRegister });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  fireEvent.click(screen.getByTestId('sign-out-confirm-close-register'));
  await act(async () => {});
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
  expect(onSignOut).not.toHaveBeenCalled();
});

test('the sign-out question orders Cancel, Sign out anyway, Close register', () => {
  openSheet({ openRegister: { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) } });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  const question = within(screen.getByTestId('sign-out-confirm'));
  const cancel = question.getByTestId('sign-out-confirm-cancel');
  const anyway = question.getByTestId('sign-out-confirm-anyway');
  const close = question.getByTestId('sign-out-confirm-close-register');
  expect(Boolean(cancel.compareDocumentPosition(anyway) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(Boolean(anyway.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
});

test('without openRegister, Sign out signs out at once', () => {
  const { onSignOut } = openSheet();
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
});

test('a cashier row is a quiet avatar row named for the cashier, with no "Switch to"', () => {
  openSheet({ cashiers: [{ uuid: 'b', name: 'Sam Lee' }] });
  const row = screen.getByTestId('user-sheet-user-b');
  expect(row.getAttribute('aria-label')).toBe('Sam Lee');
  expect(row.textContent).toBe('SLSam Lee');
  expect(classesOf('user-sheet-user-b')).toEqual(expect.arrayContaining(['min-h-11', 'px-2.5', 'web:hover:bg-accent']));
  expect(classesOf('user-sheet-user-b')).not.toContain('bg-primary');
  expect(classesOf('user-sheet-user-b-avatar')).toEqual(expect.arrayContaining(['size-9', 'bg-primary']));
  expect(screen.getByTestId('user-sheet').textContent).not.toContain('Switch to');
});

test('S1: cashier rows show and announce only positive open-cart counts', () => {
  openSheet({ cashiers: [
    { uuid: 'a', name: 'Ana', openCarts: 0 },
    { uuid: 'b', name: 'Bea', openCarts: 1 },
    { uuid: 'c', name: 'Sam', openCarts: 2 },
  ] });
  expect(screen.queryByTestId('user-sheet-user-a-open-carts')).toBeNull();
  expect(screen.getByTestId('user-sheet-user-b-open-carts').textContent).toBe('1 open cart');
  expect(screen.getByTestId('user-sheet-user-c-open-carts').textContent).toBe('2 open carts');
  expect(screen.getByTestId('user-sheet-user-a').getAttribute('aria-label')).toBe('Ana');
  expect(screen.getByTestId('user-sheet-user-b').getAttribute('aria-label')).toBe('Bea, 1 open cart');
  expect(screen.getByTestId('user-sheet-user-c').getAttribute('aria-label')).toBe('Sam, 2 open carts');
});

test('Remove is a quiet ghost button beside the row, and still asks', () => {
  const onSwitch = vi.fn();
  openSheet({ cashiers: [{ uuid: 'b', name: 'Sam' }], onRemove: vi.fn(), onSwitch });
  const remove = screen.getByTestId('user-sheet-remove-b');
  expect(screen.getByTestId('user-sheet-user-b').contains(remove)).toBe(false);
  expect(classesOf('user-sheet-remove-b')).not.toContain('bg-primary');
  fireEvent.click(remove);
  expect(screen.getByText('Remove Sam')).not.toBeNull();
  expect(onSwitch).not.toHaveBeenCalled();
});

const isDisabled = (testID: string) => {
  const node = screen.getByTestId(testID);
  return node.getAttribute('aria-disabled') === 'true' || node.hasAttribute('disabled');
};

// v2 user-sheet.tsx:498,694-700: paying, the avatar still opens the sheet, which says why it holds its actions.
test('while paying the avatar opens the sheet and it says "Finish the payment first"', () => {
  openSheet({ paying: true });
  expect(isDisabled('register-bar-avatar')).toBe(false);
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
  const hold = screen.getByTestId('user-sheet-hold');
  expect(hold.textContent).toBe('Finish the payment first');
  expect(hold.getAttribute('role')).toBe('status');
  expect(classesOf('user-sheet-hold')).toEqual(expect.arrayContaining(['border-info', 'bg-info/10']));
});

// v2 user-sheet.tsx:711 (hold={paying}), :720 (online && !busy && !paying), :809 (Sign out disabled: paying).
test('while paying the cashier rows, Remove and Sign out are held and Another account is gone', () => {
  const onSwitch = vi.fn();
  const onRemove = vi.fn();
  const { onSignOut } = openSheet({ paying: true, cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitch, onRemove });
  expect(isDisabled('user-sheet-user-b')).toBe(true);
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(onSwitch).not.toHaveBeenCalled();
  expect(isDisabled('user-sheet-remove-b')).toBe(true);
  fireEvent.click(screen.getByTestId('user-sheet-remove-b'));
  expect(screen.queryByText('Remove Sam')).toBeNull();
  expect(isDisabled('user-sheet-sign-out')).toBe(true);
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.queryByTestId('user-sheet-another-account')).toBeNull();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

test('C-4 (guard): without paying, counting or reading there is no hold notice and every row works', () => {
  const { onSignOut } = openSheet({ cashiers: [{ uuid: 'b', name: 'Sam' }], onRemove: vi.fn() });
  expect(screen.queryByTestId('user-sheet-hold')).toBeNull();
  expect(screen.queryByTestId('user-sheet-count-hold')).toBeNull();
  expect(isDisabled('user-sheet-user-b')).toBe(false);
  expect(isDisabled('user-sheet-remove-b')).toBe(false);
  expect(isDisabled('user-sheet-sign-out')).toBe(false);
  expect(screen.getByTestId('user-sheet-another-account')).not.toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(screen.getByTestId('switch-confirm')).not.toBeNull();
  fireEvent.click(screen.getByTestId('switch-confirm-cancel'));
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

// v2 user-sheet.tsx:367,905-922: no hand-over while the drawer is counted.
test('C-1: during a count the cashier rows are held, the band says why, and the rest works', () => {
  const { onSignOut, onAddAnother } = openSheet({ counting: true, cashiers: [{ uuid: 'b', name: 'Sam' }], onRemove: vi.fn() });
  expect(within(screen.getByTestId('user-sheet-switch-band')).getByTestId('user-sheet-count-hold').textContent).toBe('Finish the count first');
  expect(classesOf('user-sheet-count-hold')).toEqual(expect.arrayContaining(['text-sm', 'text-muted-foreground']));
  expect(isDisabled('user-sheet-user-b')).toBe(true);
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-remove-b'));
  expect(screen.getByText('Remove Sam')).not.toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-remove-cancel'));
  fireEvent.click(screen.getByTestId('user-sheet-another-account'));
  expect(onAddAnother).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

test('C-2 (guard against both lines at once): a payment during a count gives only its own reason', () => {
  openSheet({ counting: true, paying: true });
  expect(screen.getByTestId('user-sheet-hold')).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-count-hold')).toBeNull();
});

// The read of the register's session has no deadline, so Sign out asks instead of waiting for it.
const MAY_BE_OPEN = 'The register may still be open. Sign out anyway?';
const question = () => within(screen.getByTestId('sign-out-confirm'));
test("C-3: while the register's session is read Sign out asks, without Close register, and can sign out", () => {
  const { onSignOut } = openSheet({ reading: true });
  expect(isDisabled('user-sheet-sign-out')).toBe(false);
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  expect(question().getByText(MAY_BE_OPEN)).not.toBeNull();
  expect(question().queryByTestId('sign-out-confirm-close-register')).toBeNull();
  expect(onSignOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('sign-out-confirm-anyway'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

test('C-5: Cancel while the register is read signs nobody out and keeps the sheet, whose cashier rows work', () => {
  const { onSignOut } = openSheet({ reading: true, cashiers: [{ uuid: 'b', name: 'Sam' }] });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  fireEvent.click(screen.getByTestId('sign-out-confirm-cancel'));
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.queryByTestId('sign-out-confirm')).toBeNull();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-count-hold')).toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  expect(screen.getByTestId('switch-confirm')).not.toBeNull();
});

test('C-6: the question stays when the read ends with an open register, and then offers Close register', () => {
  const openRegister = { title: 'Main is still open at $12.00. Close it first?', onClose: vi.fn(async () => true) };
  const { change } = openSheet({ reading: true });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  change({ reading: false, openRegister });
  expect(question().getByText(openRegister.title)).not.toBeNull();
  expect(question().queryByText(MAY_BE_OPEN)).toBeNull();
  fireEvent.click(question().getByTestId('sign-out-confirm-close-register'));
  expect(openRegister.onClose).toHaveBeenCalledTimes(1);
});

test('C-6: the question stays when the read ends without an open register, and Sign out anyway signs out', () => {
  const { change, onSignOut } = openSheet({ reading: true });
  fireEvent.click(screen.getByTestId('user-sheet-sign-out'));
  change({ reading: false });
  expect(question().getByText(MAY_BE_OPEN)).not.toBeNull();
  expect(onSignOut).not.toHaveBeenCalled();
  fireEvent.click(question().getByTestId('sign-out-confirm-anyway'));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

test('C-7 (guard): a payment holds Sign out while the register is read too', () => {
  openSheet({ reading: true, paying: true });
  expect(isDisabled('user-sheet-sign-out')).toBe(true);
});

test('the Store row shows Store and the store name, and is absent without one', () => {
  openSheet({ storeName: 'Main Street' });
  expect(screen.getByTestId('user-sheet-row-store').textContent).toBe('StoreMain Street');
  cleanup();
  openSheet();
  expect(screen.queryByTestId('user-sheet-row-store')).toBeNull();
});

// v2 switch-confirm.tsx:134-140,171,274-300: a cashier row asks before the till changes hands.
function askToHandOver(extra: Partial<Parameters<typeof CashierSheet>[0]> = {}) {
  const onSwitch = vi.fn();
  openSheet({ cashiers: [{ uuid: 'b', name: 'Sam' }], onSwitch, ...extra });
  for (const id of LEFT_BEHIND) expect(screen.queryByTestId(id)).toBeNull();
  fireEvent.click(screen.getByTestId('user-sheet-user-b'));
  return { onSwitch, dialog: screen.getByTestId('switch-confirm') };
}

test('pressing a cashier row asks "Hand the till to Sam?" and does not switch yet', () => {
  const { onSwitch, dialog } = askToHandOver();
  expect(within(dialog).getByText('Hand the till to Sam?')).not.toBeNull();
  expect(within(dialog).getByText('The POS reloads as Sam.')).not.toBeNull();
  expect(screen.getByTestId('switch-confirm-cancel').textContent).toBe('Cancel');
  expect(screen.getByTestId('switch-confirm-confirm').textContent).toBe('Hand over to Sam');
  expect(onSwitch).not.toHaveBeenCalled();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

test('confirming the hand-over switches exactly once and closes the sheet', async () => {
  const { onSwitch } = askToHandOver();
  fireEvent.click(screen.getByTestId('switch-confirm-confirm'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(onSwitch).toHaveBeenCalledTimes(1);
  expect(onSwitch).toHaveBeenCalledWith('b');
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

test('Cancel on the hand-over never switches and keeps the sheet open', async () => {
  const { onSwitch } = askToHandOver();
  fireEvent.click(screen.getByTestId('switch-confirm-cancel'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(onSwitch).not.toHaveBeenCalled();
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(screen.getByTestId('user-sheet')).not.toBeNull();
});

// The @tallyui/primitives AlertDialog content has no Escape handler of its own (only Dialog's has), so this checks
// only that Escape never switches, not that it closes the confirm (a TallyUI gap).
test('Escape on the hand-over never switches', async () => {
  const { onSwitch, dialog } = askToHandOver();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(onSwitch).not.toHaveBeenCalled();
});

test('the hand-over says the drawer stays open only when given a register', () => {
  const { dialog } = askToHandOver({ drawerRegister: 'Front' });
  expect(within(dialog).getByText('The POS reloads as Sam. The drawer stays open on Front.')).not.toBeNull();
  cleanup();
  const without = askToHandOver().dialog;
  expect(within(without).getByText('The POS reloads as Sam.')).not.toBeNull();
  expect(without.textContent).not.toContain('drawer stays open');
});

// PARITY 5, v2 switch-confirm.tsx:141-176: the question shows what the leaving cashier leaves behind.
const TILES = ['switch-confirm-sales-today', 'switch-confirm-drawer'];
const LEFT_BEHIND = ['switch-confirm-left-behind', 'switch-confirm-waits', ...TILES];
const waitsText = () => Array.from(screen.getByTestId('switch-confirm-waits').children, line => line.textContent);

test.each([
  ['both', { openCarts: 2, awaitingStore: 1 }, '2 open carts · 1 unsent sale'],
  ['one open cart', { openCarts: 1, awaitingStore: 0 }, '1 open cart'],
  ['two unsent sales, no cart count', { awaitingStore: 2 }, '2 unsent sales'],
])('5: the hand-over says what waits for the cashier: %s', (_name, extra, line) => {
  askToHandOver(extra);
  expect(waitsText()).toEqual(['Waits here for you', line]);
  expect(screen.getByTestId('switch-confirm').contains(screen.getByTestId('switch-confirm-waits'))).toBe(true);
  expect(screen.getByTestId('switch-confirm-waits').getAttribute('role')).toBe('status');
  for (const tile of TILES) expect(screen.queryByTestId(tile)).toBeNull();
});

test.each([['zero', { openCarts: 0, awaitingStore: 0 }], ['absent', {}]])('5: with both counts %s the hand-over has no notice and no tile', (_name, extra) => {
  const { dialog } = askToHandOver(extra);
  for (const id of LEFT_BEHIND) expect(screen.queryByTestId(id)).toBeNull();
  expect(dialog.textContent).toBe('Hand the till to Sam?The POS reloads as Sam.CancelHand over to Sam');
});

test('5: the hand-over shows the drawer that stays, with who opened it, and is no button', () => {
  // Bob Ross is signed in and Sam takes the till: the opener is neither.
  const { dialog } = askToHandOver({ onOpenDrawer: () => {},
    drawer: { figure: '$112.00', verbs: 'Pay in · Pay out · Close register', opener: 'opened 09:05 by', openerName: 'Kim Lane' } });
  const tile = within(dialog).getByTestId('switch-confirm-drawer');
  expect(tile.textContent).toBe('Drawer stays at$112.00opened 09:05 byKL');
  expect(within(tile).getByLabelText('Kim Lane').textContent).toBe('KL');
  const pressable = 'button, a, [role="button"], [role="link"], [tabindex="0"]';
  expect([tile.matches(pressable), tile.querySelector(pressable)]).toEqual([false, null]);
  // The door is still drawn behind the question, and keeps its test ids to itself.
  expect(within(screen.getByTestId('user-sheet-drawer')).getByTestId('user-sheet-drawer-opener')).not.toBeNull();
  expect(screen.getAllByTestId('user-sheet-drawer-opener')).toHaveLength(1);
  expect(screen.queryByTestId('switch-confirm-sales-today')).toBeNull();
});

test('5: a closed register shows its last closure and no opener line', () => {
  const { dialog } = askToHandOver({ drawer: { figure: 'Register closed · last closure 12', verbs: 'Last closure · Open register' } });
  expect(within(dialog).getByTestId('switch-confirm-drawer').textContent).toBe('Drawer stays atRegister closed · last closure 12');
  expect(screen.queryByTestId('switch-confirm-drawer-opener')).toBeNull();
});

test.each([[320, 568, '128px'], [320, 400, '96px'], [1280, 800, '360px']])('5: on %d x %d what stays behind scrolls within %s, and the buttons stay out of it', (width, height, maxHeight) => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1.5 });
  const orders = { find: () => ({ $: { subscribe: () => ({ unsubscribe() {} }) } }) } as never;
  const { dialog } = askToHandOver({ openCarts: 1, sales: { orders, cashierRef: '2', currency: 'USD' }, drawer: { figure: '$112.00', verbs: '' } });
  const area = within(dialog).getByTestId('switch-confirm-left-behind');
  expect([area.style.maxHeight, area.style.flexGrow]).toEqual([maxHeight, '0']);
  for (const id of ['switch-confirm-waits', ...TILES]) expect(within(area).getByTestId(id)).not.toBeNull();
  for (const id of ['switch-confirm-cancel', 'switch-confirm-confirm']) expect(area.contains(within(dialog).getByTestId(id))).toBe(false);
});

test.each([
  ['a parked sale and one in the cart', '2 open carts', async () => {
    fireEvent.click(screen.getByText('Cold Brew'));
    expect(cartLine('Cold Brew').quantity).toBe('1');
    expect(parkedTabs()).toHaveLength(1);
  }],
  // The finished sale still has its lines on the receipt, and is not open.
  ['a parked sale over the receipt of a paid one', '1 open cart · 1 unsent sale', async () => {
    fireEvent.click(screen.getByText('Cold Brew'));
    expect(parkedTabs()).toHaveLength(1);
    fireEvent.click(screen.getByTestId('cart-checkout'));
    await takeCash(400);
    expect(await screen.findByTestId('receipt-order')).not.toBeNull();
  }],
  ['a parked sale and an empty cart', '1 open cart', async () => {
    expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
    expect(parkedTabs()).toHaveLength(1);
  }],
])('5: the till counts its open sales for the hand-over: %s', async (_name, line, reach) => {
  await withTill('Espresso', async () => {
    await act(async () => { fireEvent.click(screen.getByTestId('new-order-tab')); });
    // The tab shows once the copy is stored; the cart is emptied after that.
    await waitFor(() => {
      expect(parkedTabs()).toHaveLength(1);
      expect(screen.getByText(EMPTY_CART_TEXT)).not.toBeNull();
    });
    await reach();
    pressInSheet('user-sheet-user-b');
    // The outbox counts the paid sale after its receipt is drawn.
    await waitFor(() => expect(waitsText()).toEqual(['Waits here for you', line]));
  });
}, 20_000);

// PARITY 134: the register's row and its pane. The till is at the second register: neither the first nor the last.
const REGISTERS: SheetRegister['registers'] = [
  { id: 'r1', name: 'Front', counters: { lastClosureNumber: 3 } },
  { id: 'r2', name: 'Bar', counters: { lastClosureNumber: 12 } },
  { id: 'r3', name: 'Lane', counters: { lastClosureNumber: 7 }, currencyMismatch: 'other' },
  { id: 'r4', name: 'Yard', counters: { lastClosureNumber: 0 } },
  { id: 'r5', name: 'Kiosk', currencyMismatch: 'unknown' },
];
const isOff = (testID: string) => {
  const element = screen.getByTestId(testID);
  return element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled');
};
/** The sheet of a till at Bar, open; `set` draws it again with other props. */
function sheetAtBar(first: Partial<SheetRegister> = {}, extra: Partial<Parameters<typeof CashierSheet>[0]> = {}) {
  let answer!: (moved: boolean) => void;
  const onSwitch = vi.fn((_id: string) => new Promise<boolean>(resolve => { answer = resolve; }));
  const onOpen = vi.fn();
  const sheet = (register: Partial<SheetRegister>, more: typeof extra) => <>
    <CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} onAddAnother={() => {}} onSignOut={() => {}} adminUrl="https://shop.example/wp-admin"
      register={{ name: 'Bar', registers: REGISTERS, boundId: 'r2', onOpen, onSwitch, ...register }} {...extra} {...more} /><PortalHost /></>;
  const view = render(sheet(first, {}));
  const open = () => fireEvent.click(screen.getByTestId('register-bar-avatar'));
  open();
  return { onOpen, onSwitch, open, answer: (moved: boolean) => act(async () => answer(moved)),
    set: (register: Partial<SheetRegister>, more: typeof extra = {}) => view.rerender(sheet(register, more)) };
}
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
function expectFirstPage() {
  for (const testID of ['user-sheet-avatar', 'user-sheet-row-register', 'user-sheet-foot', 'user-sheet-sign-out']) expect(screen.getByTestId(testID)).not.toBeNull();
  expect(screen.queryByTestId('user-sheet-register-band')).toBeNull();
}

test('134: the register stands under the store, and in the description between the store and the sign-in', () => {
  sheetAtBar({}, { storeName: 'Shop', signedInAt: Date.now() });
  const store = screen.getByTestId('user-sheet-row-store');
  const row = screen.getByTestId('user-sheet-row-register');
  expect(store.nextElementSibling).toBe(row);
  expect(row.textContent).toBe('RegisterBarSwitch');
  expect(screen.getByTestId('user-sheet-description').textContent).toMatch(/^Shop · Bar · since /);
  cleanup();
  sheetAtBar();
  expect(screen.queryByTestId('user-sheet-row-store')).toBeNull();
  expect(screen.getByTestId('user-sheet-row-register')).not.toBeNull();
  cleanup();
  openSheet({ storeName: 'Shop' });
  expect(screen.queryByTestId('user-sheet-row-register')).toBeNull();
  expect(screen.getByTestId('user-sheet-description').textContent).toBe('Shop');
});

test('134: a till that may not move says why under the name; while paying the sheet\'s own reason stands alone', () => {
  const { set, onOpen } = sheetAtBar({ blocked: 'Not now.' });
  expect(screen.getByTestId('user-sheet-register-blocked').textContent).toBe('Not now.');
  expect(isOff('user-sheet-register-switch')).toBe(true);
  set({ blocked: 'Not now.' }, { paying: true });
  expect(screen.queryByTestId('user-sheet-register-blocked')).toBeNull();
  expect(isOff('user-sheet-register-switch')).toBe(true);
  press('user-sheet-register-switch');
  expect(onOpen).not.toHaveBeenCalled();
  set({});
  expect(isOff('user-sheet-register-switch')).toBe(false);
});

test('134: the pane lists the registers in the store\'s order; the till\'s own and one of another currency cannot be picked', () => {
  const { onOpen } = sheetAtBar();
  press('user-sheet-register-switch');
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(within(screen.getByTestId('user-sheet')).getByText('Switch register')).not.toBeNull();
  const band = screen.getByTestId('user-sheet-register-band');
  expect(band.getAttribute('role')).toBe('radiogroup');
  expect(Array.from(band.querySelectorAll('[role="radio"]')).map(row => [row.textContent, row.getAttribute('aria-checked')])).toEqual([
    ['FrontLast closure #3', 'false'], ['BarLast closure #12', 'true'], ['LaneAnother store\'s currency', 'false'], ['Yard', 'false'], ['Kiosk', 'false']]);
  expect(REGISTERS.filter(({ id }) => isOff(`user-sheet-register-${id}`)).map(({ id }) => id)).toEqual(['r2', 'r3']);
  expect(REGISTERS.filter(({ id }) => classesOf(`user-sheet-register-${id}`).includes('opacity-45')).map(({ id }) => id)).toEqual(['r2', 'r3']);
  for (const id of ['r2', 'r3']) {
    press(`user-sheet-register-${id}`);
    expect(screen.queryByTestId('switch-confirm')).toBeNull();
  }
  press('user-sheet-register-r5');
  expect(screen.getByTestId('switch-confirm').textContent).toContain('Switch to Kiosk?');
});

test('134: Back, and closing in the pane, leave the sheet at its first page', () => {
  const { open } = sheetAtBar();
  expectFirstPage();
  press('user-sheet-register-switch');
  for (const testID of ['user-sheet-body', 'user-sheet-foot', 'user-sheet-sign-out']) expect(screen.queryByTestId(testID)).toBeNull();
  press('user-sheet-pane-back');
  expectFirstPage();
  for (const close of [() => press('user-sheet-close'), () => press('user-sheet-close-x'), () => fireEvent.keyDown(screen.getByTestId('user-sheet'), { key: 'Escape' })]) {
    press('user-sheet-register-switch');
    close();
    expect(screen.queryByTestId('user-sheet')).toBeNull();
    open();
    expectFirstPage();
  }
});

test('134: the focus goes to Back with the pane and to Switch with the way back, and stays put as the sheet opens', () => {
  const { open } = sheetAtBar();
  const focused = () => document.activeElement?.getAttribute('data-testid');
  expect(focused()).not.toBe('user-sheet-register-switch');
  press('user-sheet-register-switch');
  expect(focused()).toBe('user-sheet-pane-back');
  press('user-sheet-pane-back');
  expect(focused()).toBe('user-sheet-register-switch');
  // Closed in the pane, the sheet opens at its first page without taking the focus there.
  press('user-sheet-register-switch');
  press('user-sheet-close');
  open();
  expectFirstPage();
  expect(focused()).not.toBe('user-sheet-register-switch');
});

test('134: the focus moves once per press: a new list leaves it where the cashier put it, and so does the next opening', () => {
  const { set, open } = sheetAtBar();
  const focused = () => document.activeElement?.getAttribute('data-testid');
  press('user-sheet-register-switch');
  expect(focused()).toBe('user-sheet-pane-back');
  act(() => screen.getByTestId('user-sheet-close-x').focus());
  expect(focused()).toBe('user-sheet-close-x');
  set({ registers: [...REGISTERS, { id: 'r6', name: 'Door' }] });
  expect(screen.getByTestId('user-sheet-register-r6')).not.toBeNull();
  expect(focused()).toBe('user-sheet-close-x');
  press('user-sheet-pane-back');
  // Closed before the pane was drawn: that press moves no focus at the next opening.
  act(() => { press('user-sheet-register-switch'); press('user-sheet-close-x'); });
  expect(screen.queryByTestId('user-sheet')).toBeNull();
  open();
  expectFirstPage();
  expect(focused()).not.toBe('user-sheet-register-switch');
});

test.each([
  ['a reason not to move', { blocked: 'Not now.' }, {}],
  ['a payment', {}, { paying: true }],
])('134: %s that comes while the question is open takes it away and switches nothing', (_name, register, more) => {
  const { set, onSwitch } = sheetAtBar();
  press('user-sheet-register-switch');
  press('user-sheet-register-r1');
  expect(screen.getByTestId('switch-confirm')).not.toBeNull();
  set(register, more);
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(REGISTERS.every(({ id }) => isOff(`user-sheet-register-${id}`))).toBe(true);
  // The question does not come back by itself.
  set({});
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(isOff('user-sheet-register-r1')).toBe(false);
  expect(onSwitch).not.toHaveBeenCalled();
});

test('134: two confirms at once switch once; the rows wait for the answer, a no keeps the pane and a yes closes the sheet', async () => {
  const { onSwitch, answer } = sheetAtBar();
  press('user-sheet-register-switch');
  press('user-sheet-register-r4');
  act(() => { press('switch-confirm-confirm'); press('switch-confirm-confirm'); });
  expect(onSwitch.mock.calls).toEqual([['r4']]);
  expect(screen.queryByTestId('switch-confirm')).toBeNull();
  expect(REGISTERS.every(({ id }) => isOff(`user-sheet-register-${id}`))).toBe(true);
  await answer(false);
  expect(isOff('user-sheet-register-r4')).toBe(false);
  press('user-sheet-register-r4');
  press('switch-confirm-confirm');
  await answer(true);
  expect(onSwitch).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('user-sheet')).toBeNull();
});

test('134: a switch answered after the sheet was closed and opened again leaves it open', async () => {
  const { open, answer } = sheetAtBar();
  press('user-sheet-register-switch');
  press('user-sheet-register-r1');
  press('switch-confirm-confirm');
  press('user-sheet-close');
  open();
  await answer(true);
  expectFirstPage();
});
