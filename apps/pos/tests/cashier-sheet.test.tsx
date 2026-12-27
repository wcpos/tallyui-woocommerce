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
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { parkedTabs } from './open-orders-helpers';
import { takeCash } from './tender-helpers';
import { CashierSheet } from '../components/cashier-sheet';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { classesOf } from './classes-of';
import { memoryStorage } from './memory-storage';

function SaleScreen(props: SaleScreenProps) {
  return <><SaleScreenWithoutHost {...props} /><PortalHost /></>;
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
const openTab = () => within(screen.getByTestId('open-order-strip')).getAllByRole('tab', { selected: true })[0].getAttribute('data-testid');
function OrderStoreReady() {
  const outbox = useOutbox();
  return outbox.enabled && outbox.orders ? <span>Order store ready</span> : null;
}

// A till with a switch asked for, whose renewal waits for `answer`. As SessionProvider's switchCashier does, a renewal
// that works then runs the till's before-leave handler. `answer` resolves the switch's own: null, the cashier changed.
async function withWaitingSwitch(product: string | null, run: (till: {
  parkedCarts: ParkedCartCollection; insert: MockInstance<ParkedCartCollection['insert']>; answer(failure?: string): Promise<string | null>;
}) => Promise<void>) {
  await withParkedCarts(async parkedCarts => {
    let renewed!: (failure: string | null) => void;
    const renewal = new Promise<string | null>(resolve => { renewed = resolve; });
    const onSwitchCashier = vi.fn(async () => await renewal ?? await runBeforeLeave());
    const home = `https://shop.example/${crypto.randomUUID()}`;
    saveSession({
      site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
      tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'a', displayName: 'Paul' } },
    });
    render(<SessionProvider><OutboxProvider transportFor={() => ({ send: async () => ({ kind: 'retry', reason: 'network' }) })} storage={getRxStorageMemory()}>
      <OrderStoreReady /><SaleScreen {...props} parkedCarts={parkedCarts} onSwitchCashier={onSwitchCashier} />
    </OutboxProvider></SessionProvider>);
    await screen.findByText('Order store ready');
    if (product) fireEvent.click(screen.getByText(product));
    const insert = vi.spyOn(parkedCarts, 'insert');
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-user-b'));
    await act(async () => { fireEvent.click(screen.getByTestId('switch-confirm-confirm')); });
    expect(onSwitchCashier).toHaveBeenCalledExactlyOnceWith('b');
    expect(screen.getByText('Switching cashier…')).not.toBeNull();
    expect(insert).not.toHaveBeenCalled();
    await run({ parkedCarts, insert, answer: async failure => {
      await act(async () => { renewed(failure ?? null); await onSwitchCashier.mock.results[0].value; });
      return onSwitchCashier.mock.results[0].value;
    } });
    expect(screen.queryByText('Switching cashier…')).toBeNull();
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
    // A wide till has no message line beside the tender: it shows once the cashier is back at the cart.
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
    const onAddCashier = vi.fn();
    render(<SaleScreen {...props} parkedCarts={parkedCarts} onAddCashier={onAddCashier} />);
    fireEvent.click(screen.getByText('Espresso'));
    fireEvent.click(screen.getByTestId('register-bar-avatar'));
    fireEvent.click(screen.getByTestId('user-sheet-another-account'));
    await waitFor(() => expect(onAddCashier).toHaveBeenCalledTimes(1));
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
  render(<OnlineStatusContext.Provider value={{ status }}>
    <CashierSheet name="Bob Ross" cashiers={[]} onSwitch={() => {}} {...handlers} {...extra} /><PortalHost />
  </OnlineStatusContext.Provider>);
  fireEvent.click(screen.getByTestId('register-bar-avatar'));
  return handlers;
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

test('without paying there is no hold notice and every row works', () => {
  const { onSignOut } = openSheet({ cashiers: [{ uuid: 'b', name: 'Sam' }], onRemove: vi.fn() });
  expect(screen.queryByTestId('user-sheet-hold')).toBeNull();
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
