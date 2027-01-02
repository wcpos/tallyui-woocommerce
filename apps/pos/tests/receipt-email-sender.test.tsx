// The app's one receipt email sender, above the screens: a till opened straight on /orders sends too.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { useState, type ReactNode } from 'react';
import { CustomerServiceError, type SyncContext } from '@tallyui/core';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ReceiptEmailSender } from '../components/receipt-email-sender';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { PENDING_KEY, saveSession, type Session } from '../lib/auth/session';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { databaseName } from '../lib/catalogue/start-catalogue';
import { queueReceiptEmail, receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
addRxPlugin(RxDBMigrationSchemaPlugin);
let collection: ReceiptEmailCollection;
let auth: ReturnType<typeof useSession>;
let session: Session;
let storage: ReturnType<typeof getRxStorageMemory>;
/** Swaps the catalogue in the context, as CatalogueProvider does at a sign-out, a switch and a sign-in. */
let setCatalogue: (receiptEmails: ReceiptEmailCollection | null) => void;
/** One line per post: the token it went out with, the order and the address. */
let posts: string[];
let answer: Promise<void>;
/** Opens a cashier's catalogue database; a second call finds the rows of the first, closed one. */
async function openDatabase(id = 2) {
  const name = databaseName({ ...session, tokens: { ...session.tokens, user: { ...session.tokens.user, id } } });
  const db = await createRxDatabase({ name, multiInstance: false, storage });
  return (await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies } })).receipt_emails;
}
beforeEach(async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
  [posts, answer] = [[], Promise.resolve()];
  const home = `https://shop.example/${crypto.randomUUID()}`;
  session = {
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'first', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  };
  storage = getRxStorageMemory();
  collection = await openDatabase();
});
afterEach(async () => {
  cleanup();
  await collection.database.close();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const connector = { ...createWooCommerceConnector(), emailReceipt: async (context: SyncContext, orderId: string, email: string) => {
  posts.push(`${context.headers.Authorization} ${orderId} ${email}`);
  await answer;
} };
function Probe() {
  auth = useSession();
  const outbox = useOutbox();
  return <span data-testid="probe">{!auth.ready ? 'starting' : outbox.enabled && outbox.orders ? 'orders open' : 'no orders'}</span>;
}
function Catalogue({ children }: { children: ReactNode }) {
  const [receiptEmails, set] = useState<ReceiptEmailCollection | null>(collection);
  setCatalogue = set;
  const catalogue = receiptEmails && { connector, receiptEmails };
  return <CatalogueContext.Provider value={{ catalogue, products: [], status: 'ready' } as never}>{children}</CatalogueContext.Provider>;
}
async function open(children: ReactNode, signedIn = true) {
  if (signedIn) saveSession(session);
  render(<SessionProvider><Catalogue>
    <OutboxProvider transportFor={() => ({ send: () => new Promise<never>(() => {}) })} storage={getRxStorageMemory()}><Probe />{children}</OutboxProvider>
  </Catalogue></SessionProvider>);
  await vi.waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(signedIn ? 'orders open' : 'no orders'));
}
const queue = (id: string) => queueReceiptEmail(collection, id, `order-${id}@example.invalid`, undefined, { storeOrderId: id });
const status = async (id: string) => (await collection.findOne(id).exec())?.status;
/** Signs in at the same store; user 2 is the cashier of `session`. */
function signIn(token: string, user = 2) {
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site: session.site, mode: 'reauth' }));
  act(() => { auth.completeSignIn(`?state=s&access_token=${token}&refresh_token=r&expires_at=2000000000&id=${user}&uuid=${user === 2 ? 'cashier' : `user-${user}`}&display_name=Paul`); });
}
/** The cashier's next sign-in: their database opens again, as a new collection. */
async function signInAgain() {
  collection = await openDatabase();
  signIn('second');
  act(() => setCatalogue(collection));
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

test('a queued email goes out once, to its address and order, with no till mounted', async () => {
  await queue('901');
  await open(<ReceiptEmailSender />);
  await vi.waitFor(async () => expect(await status('901')).toBe('sent'));
  await settle();
  expect(posts).toEqual(['Bearer first 901 order-901@example.invalid']);
});

test('the till itself sends nothing: there is one sender', async () => {
  await queue('901');
  await open(<SaleScreen storeSettings={noTaxSettings} connector={connector} currency="USD" products={[]} storeName="Store" cashierName="Paul"
    cashierRef="2" status="ready" onSignOut={() => {}} mailer={{ send: async id => { posts.push(`till ${id}`); } }} receiptEmails={collection} />);
  await settle();
  expect([posts, await status('901')]).toEqual([[], 'queued']);
});

test('with no session nothing is sent and nothing throws', async () => {
  await queue('901');
  await open(<ReceiptEmailSender />, false);
  await settle();
  expect([posts, await status('901')]).toEqual([[], 'queued']);
});

test('a new token for the cashier does not repeat a send, and the next email goes out with it', async () => {
  let finish!: () => void;
  answer = new Promise(resolve => { finish = resolve; });
  await queue('901');
  await open(<ReceiptEmailSender />);
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: 's', site: auth.session!.site, mode: 'reauth' }));
  act(() => { auth.completeSignIn('?state=s&access_token=second&refresh_token=r&expires_at=2000000000&id=2&uuid=cashier&display_name=Paul'); });
  await settle();
  finish();
  await vi.waitFor(async () => expect(await status('901')).toBe('sent'));
  await queue('902');
  await vi.waitFor(async () => expect(await status('902')).toBe('sent'), { timeout: 3000 });
  expect(posts).toEqual(['Bearer first 901 order-901@example.invalid', 'Bearer second 902 order-902@example.invalid']);
});

test('signing out just as a send starts does not mark the email failed', async () => {
  await open(<ReceiptEmailSender />);
  let closed: Promise<boolean> | undefined;
  collection.update$.subscribe(event => {
    if (event.documentData.status !== 'sending') return;
    act(() => { auth.signOut(); setCatalogue(null); });
    closed = collection.database.close();
  });
  await queue('901');
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  await closed;
  expect(auth.session).toBeNull();
  await signInAgain();
  await vi.waitFor(async () => expect(['sent', 'failed']).toContain(await status('901')));
  await settle();
  expect([await status('901'), posts]).toEqual(['sent', ['Bearer first 901 order-901@example.invalid']]);
});

test('a send under way when another cashier takes over goes out once, with the sign-in of the cashier who queued it', async () => {
  const theirs = await openDatabase(3);
  await open(<ReceiptEmailSender />);
  // The sign-in and the catalogue change in one render: only the sender's key keeps the two cashiers apart.
  collection.update$.subscribe(event => {
    if (event.documentData.status === 'sending') act(() => { signIn('other', 3); setCatalogue(theirs); });
  });
  await queue('901');
  await vi.waitFor(async () => expect(await status('901')).toBe('sent'));
  await settle();
  expect([auth.session?.tokens.accessToken, posts]).toEqual(['other', ['Bearer first 901 order-901@example.invalid']]);
  await theirs.database.close();
});

test('another cashier sends nothing while the context still holds the catalogue of the one before', async () => {
  await open(<ReceiptEmailSender />);
  signIn('other', 3);
  await vi.waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('orders open'));
  await queue('901');
  await settle();
  expect([posts, await status('901')]).toEqual([[], 'queued']);
});

test.each([
  ['accepted while signed out', false, undefined, { status: 'sent', attempts: 1 }],
  ['refused while signed out', false, new CustomerServiceError('invalid', 'Invalid order ID'),
    { status: 'failed', attempts: 1, error: 'The store refused the email: Invalid order ID' }],
  ['accepted after the next sign-in', true, undefined, { status: 'sent', attempts: 1 }],
] as const)('a sign-out during a send does not repeat it: %s', async (_name, late, refusal, row) => {
  let finish!: () => void;
  answer = new Promise((resolve, reject) => { finish = () => (refusal ? reject(refusal) : resolve()); });
  await queue('901');
  await open(<ReceiptEmailSender />);
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  act(() => { auth.signOut(); setCatalogue(null); });
  await collection.database.close();
  if (!late) finish();
  await settle();
  await signInAgain();
  await vi.waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('orders open'));
  await settle();
  if (late) { expect(await status('901')).toBe('sending'); finish(); }
  await vi.waitFor(async () => expect((await collection.findOne('901').exec())?.toJSON()).toMatchObject(row));
  await settle();
  expect(posts).toEqual(['Bearer first 901 order-901@example.invalid']);
});

test('#1076 E-3: without the waiting emails the sender sends nothing and does not throw', async () => {
  await queue('901');
  await open(<CatalogueContext.Provider value={{ catalogue: { connector }, products: [], status: 'ready' } as never}>
    <ReceiptEmailSender /><span>After the sender</span></CatalogueContext.Provider>);
  await settle();
  expect(screen.getByText('After the sender')).not.toBeNull();
  expect([posts, await status('901')]).toEqual([[], 'queued']);
});
