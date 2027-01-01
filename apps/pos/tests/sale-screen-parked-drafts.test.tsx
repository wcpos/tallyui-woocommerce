import { cleanup, configure, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { addRxPlugin, createRxDatabase, type RxStorage } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider } from '../lib/auth/session-context';
import { saveSession } from '../lib/auth/session';
import { CATALOGUE_VIEW_KEY } from '../lib/catalogue/catalogue-view-state';
import { OnlineStatusContext } from '../lib/online/online-status';
import { RegisterProvider, useRegister } from '../lib/register/register-context';
import { startPass } from '../lib/sale/one-copy-at-start';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { parkedCartMigrationStrategies, parkedCartSchema, type ParkedCartCollection } from '../lib/sale/parked-carts';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import { noTaxSettings } from './fixtures/store-settings';
import { sessionsOff } from './cart-head-helpers';
import { memoryStorage } from './memory-storage';
import { parkedTabs } from './open-orders-helpers';

// The real list, watched: these tests are about what the sale screen gives it (#1085).
vi.mock('../lib/sale/use-parked-drafts', async importOriginal => {
  const real = await importOriginal<typeof import('../lib/sale/use-parked-drafts')>();
  return { ...real, useParkedDrafts: vi.fn(real.useParkedDrafts) };
});

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });
addRxPlugin(RxDBMigrationSchemaPlugin);

const connector = createWooCommerceConnector();
let storage: RxStorage<any, any>;
let parkedCarts: ParkedCartCollection;
let register: ReturnType<typeof useRegister>;
let outbox: ReturnType<typeof useOutbox>;

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem(CATALOGUE_VIEW_KEY, JSON.stringify({ browseBy: 'all' }));
  const home = `https://shop.example/${crypto.randomUUID()}`;
  saveSession({
    site: { name: stores[0].name, home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'test', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  storage = getRxStorageMemory();
  const db = await createRxDatabase({ name: `parked_${crypto.randomUUID()}`, storage, multiInstance: false });
  await db.addCollections({ parked_carts: { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies } });
  parkedCarts = db.collections.parked_carts as ParkedCartCollection;
  startPass.runs.clear();
  startPass.storedHere.clear();
  vi.mocked(useParkedDrafts).mockClear();
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await parkedCarts.database.close();
});

function Probe() { register = useRegister(); outbox = useOutbox(); return null; }
const orders = () => (outbox as typeof outbox & { enabled: true }).orders!;
/** The till as a page load draws it, with its order store open and checked. */
async function loadTill() {
  render(<OnlineStatusContext.Provider value={{ status: 'online-website-available' }}><SessionProvider>
    <OutboxProvider transportFor={() => ({ send: async () => ({ kind: 'results', results: [] }) })} storage={storage}>
      <RegisterProvider>
        <Probe />
        <SaleScreen storeSettings={noTaxSettings} connector={connector} currency={stores[0].currency} products={products}
          storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}}
          parkedCarts={parkedCarts} heldCartKey="held-test" />
        <PortalHost />
      </RegisterProvider>
    </OutboxProvider>
  </SessionProvider></OnlineStatusContext.Provider>);
  await waitFor(() => expect(outbox.enabled && outbox.orders && register?.boundRegisterId && !register.loading).toBe(true));
  await waitFor(() => expect(given().drafts).toBe(orders().database.collections.drafts));
}
/** What the sale screen gave the list at its last render. */
function given() {
  const [drafts, options] = vi.mocked(useParkedDrafts).mock.lastCall!;
  return { drafts, ...options! };
}
const openRegister = async () => {
  await act(async () => { await register.actions.openSession({ expectedFloatMinor: null, countedFloatMinor: 10000 }); });
  await waitFor(() => expect(register.saleSession?.id).toBeTruthy());
};

test('#1085 T-10 the list is told whether register sessions are on', async () => {
  await loadTill();
  expect(given().sessionsOn).toBe(true);
  await openRegister();
  expect(given().sessionsOn).toBe(true);
  cleanup();
  sessionsOff();
  await loadTill();
  expect(given().sessionsOn).toBe(false);
});

test('#1085 T-11 the list is told which sale is on screen, also after New order', async () => {
  await loadTill();
  await openRegister();
  fireEvent.click(await screen.findByText('Espresso'));
  const live = async () => (await orders().database.collections.drafts.find().exec())
    .map((doc: any) => JSON.parse(doc.data)).filter((draft: any) => draft.live).map((draft: any) => draft.id);
  await waitFor(async () => expect(await live()).toHaveLength(1));
  const [first] = await live();
  expect(given().cartId).toBe(first);
  fireEvent.click(screen.getByTestId('new-order-tab'));
  await waitFor(() => expect(parkedTabs()).toHaveLength(1));
  expect(given().cartId).toEqual(expect.any(String));
  expect(given().cartId).not.toBe(first);
});

test('#1085 T-12 the list is given the order collection', async () => {
  await loadTill();
  expect(given().orders).toBe(orders());
});
