// The app's one receipt email sender, above the screens: a till opened straight on /orders sends too.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addRxPlugin, createRxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import type { ReactNode } from 'react';
import type { SyncContext } from '@tallyui/core';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ReceiptEmailSender } from '../components/receipt-email-sender';
import { SaleScreen } from '../components/sale-screen';
import { SessionProvider, useSession } from '../lib/auth/session-context';
import { PENDING_KEY, saveSession } from '../lib/auth/session';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { queueReceiptEmail, receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { OutboxProvider, useOutbox } from '../lib/sale/outbox-context';
import { noTaxSettings } from './fixtures/store-settings';
addRxPlugin(RxDBMigrationSchemaPlugin);
let collection: ReceiptEmailCollection;
let auth: ReturnType<typeof useSession>;
/** One line per post: the token it went out with, the order and the address. */
let posts: string[];
let answer: Promise<void>;
beforeEach(async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
  [posts, answer] = [[], Promise.resolve()];
  const db = await createRxDatabase({ name: `email_sender_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
  ({ receipt_emails: collection } = await db.addCollections<{ receipt_emails: ReceiptEmailCollection }>({
    receipt_emails: { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies } }));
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
async function open(children: ReactNode, signedIn = true) {
  const home = `https://shop.example/${crypto.randomUUID()}`;
  if (signedIn) saveSession({
    site: { name: 'Store', home, wpApiUrl: `${home}/wp-json`, wcposApiUrl: `${home}/wp-json/wcpos/v2`, authUrl: `${home}/wcpos-auth/` },
    tokens: { accessToken: 'first', refreshToken: 'test', expiresAt: 2000000000, user: { id: 2, uuid: 'cashier', displayName: 'Paul' } },
  });
  render(<SessionProvider><CatalogueContext.Provider value={{ catalogue: { connector, receiptEmails: collection }, products: [], status: 'ready' } as never}>
    <OutboxProvider transportFor={() => ({ send: () => new Promise<never>(() => {}) })} storage={getRxStorageMemory()}><Probe />{children}</OutboxProvider>
  </CatalogueContext.Provider></SessionProvider>);
  await vi.waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(signedIn ? 'orders open' : 'no orders'));
}
const queue = (id: string) => queueReceiptEmail(collection, id, `order-${id}@example.invalid`, undefined, { storeOrderId: id });
const status = async (id: string) => (await collection.findOne(id).exec())?.status;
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
  collection.update$.subscribe(event => { if (event.documentData.status === 'sending') act(() => auth.signOut()); });
  await queue('901');
  await vi.waitFor(async () => expect(['sent', 'failed']).toContain(await status('901')));
  expect([auth.session, await status('901'), posts]).toEqual([null, 'sent', ['Bearer first 901 order-901@example.invalid']]);
});
