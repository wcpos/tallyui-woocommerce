import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { RxCollection } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { createTallyDatabase } from '@tallyui/database';
import { presetRange } from '@tallyui/pos';
import { PortalHost } from '@tallyui/primitives';
import { CouponsScreen, expiresLabel, gmtDayText } from '../components/coupons-screen';
import { areaColumnsKey } from '../lib/area-columns';
import { CatalogueContext } from '../lib/catalogue/catalogue-context';
import { CARD_CLASSES } from './classes-of';
import { COARSE, FINE, stubMatchMedia } from './match-media';
import { memoryStorage } from './memory-storage';

const connector = createWooCommerceConnector();
const base = { used_by: [], status: 'publish' };
const couponDocs = [
  { uuid: 'c-1', id: 1, code: '10off', discount_type: 'percent', amount: '10', description: 'Ten percent off',
    date_created_gmt: '2026-03-01T10:00:00', usage_count: 3, usage_limit: 10, ...base },
  { uuid: 'c-2', id: 2, code: '5dollars', discount_type: 'fixed_cart', amount: '5', description: 'five dollars off',
    date_created_gmt: '2026-02-01T10:00:00', usage_count: 3, usage_limit: 0, ...base },
  { uuid: 'c-3', id: 3, code: 'old', discount_type: 'fixed_product', amount: '2', description: 'Expired',
    date_created_gmt: '2026-01-01T10:00:00', date_expires_gmt: '2020-01-01T00:00:00', usage_count: 3, ...base },
];

let db: Awaited<ReturnType<typeof createTallyDatabase>>;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  db = await createTallyDatabase({ connector, name: `coupons_screen_${crypto.randomUUID()}`, storage: getRxStorageMemory() });
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.close();
});

function renderScreen(coupons: RxCollection = db.coupons, onBack = vi.fn()) {
  const view = render(<><CouponsScreen coupons={coupons} currency="USD" locale="en_US" onBack={onBack} /><PortalHost /></>);
  return { ...view, onBack };
}

async function withCoupons() {
  await db.coupons.bulkInsert(couponDocs);
  const rendered = renderScreen();
  await screen.findByTestId('coupons-row-10off');
  return rendered;
}

const row = (code: string) => within(screen.getByTestId(`coupons-row-${code}`));
const rowCodes = () => screen.queryAllByTestId(/^coupons-row-/).map(el => el.getAttribute('data-testid'));
const typeSearch = (text: string) => fireEvent.change(screen.getByTestId('search-coupons'), { target: { value: text } });

test('the table lists the coupons under v2 headers, newest first, with amount and type labels', async () => {
  await withCoupons();
  expect(screen.getByTestId('screen-coupons')).not.toBeNull();
  expect(screen.getByRole('heading', { name: 'Coupons' })).not.toBeNull();
  const headers = screen.getAllByTestId(/^coupons-head-/).map(el => el.textContent);
  expect(headers).toEqual(['Active', 'Code', 'Amount', 'Type', 'Description', 'Usage', 'Expiry Date']);
  expect(rowCodes()).toEqual(['coupons-row-10off', 'coupons-row-5dollars', 'coupons-row-old']);
  expect(row('10off').getByText('10%')).not.toBeNull();
  expect(row('10off').getByText('Percentage')).not.toBeNull();
  expect(row('5dollars').getByText('$5.00')).not.toBeNull();
  expect(row('5dollars').getByText('Fixed Cart')).not.toBeNull();
  expect(row('old').getByText('Fixed Product')).not.toBeNull();
  expect(row('5dollars').getByText('five dollars off')).not.toBeNull();
});

test('an unknown discount type reads as itself, and the expiry date shows in the locale without a time', async () => {
  await db.coupons.insert({ uuid: 'c-9', id: 9, code: 'later', discount_type: 'store_credit', amount: '1',
    date_expires_gmt: '2099-06-15T12:00:00', ...base });
  renderScreen();
  await screen.findByTestId('coupons-row-later');
  expect(row('later').getByText('store_credit')).not.toBeNull();
  const expected = new Date('2099-06-15T12:00:00Z').toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
  expect(row('later').getByTestId('coupon-expiry-later').textContent).toBe(expected);
});

test('usage reads count / limit with a positive limit, and only the count with a limit of 0 or none', async () => {
  await db.coupons.bulkInsert(couponDocs);
  await db.coupons.insert({ uuid: 'c-8', id: 8, code: 'nolimit', discount_type: 'percent', amount: '1', ...base });
  renderScreen();
  await screen.findByTestId('coupons-row-10off');
  expect(row('10off').getByTestId('coupon-usage-10off').textContent).toBe('3 / 10');
  expect(row('5dollars').getByTestId('coupon-usage-5dollars').textContent).toBe('3');
  expect(row('old').getByTestId('coupon-usage-old').textContent).toBe('3');
  expect(row('nolimit').getByTestId('coupon-usage-nolimit').textContent).toBe('0');
});

test('a published coupon with no expiry is Active; one whose expiry has passed is Inactive', async () => {
  await withCoupons();
  expect(row('10off').getByText('Active')).not.toBeNull();
  expect(row('10off').queryByText('Inactive')).toBeNull();
  expect(row('old').getByText('Inactive')).not.toBeNull();
  expect(row('old').queryByText('Active')).toBeNull();
});

// react-native-web drops className from the DOM, so read it off the component that took the testID (as logs-screen.test).
type Fiber = { memoizedProps?: { testID?: string; className?: unknown }; return?: Fiber; alternate?: Fiber };
function classesOf(testID: string): string[] {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  const key = (prefix: string) => Object.keys(node).find(name => name.startsWith(prefix))!;
  const created = node[key('__reactFiber$')] as Fiber;
  let fiber: Fiber | undefined = created.memoizedProps === node[key('__reactProps$')] ? created : created.alternate;
  const found: string[] = [];
  for (; fiber; fiber = fiber.return) {
    const { className, testID: id } = fiber.memoizedProps ?? {};
    if (id === testID && typeof className === 'string') found.push(...className.split(/\s+/));
  }
  return found;
}

test('the status is v2\'s dot and word, no badge: a green dot for Active, a grey one for Inactive', async () => {
  await withCoupons();
  expect(screen.getByTestId('coupon-active-10off').textContent).toBe('Active');
  expect(classesOf('coupon-active-10off-dot')).toEqual(expect.arrayContaining(['size-2', 'rounded-full', 'bg-success']));
  expect(screen.getByTestId('coupon-active-old').textContent).toBe('Inactive');
  expect(classesOf('coupon-active-old-dot')).toContain('bg-muted-foreground');
  // A Badge is a filled, bordered pill; the status is a plain row.
  expect(classesOf('coupon-active-10off')).toEqual(['flex-row', 'items-center', 'gap-1.5']);
});

test('search matches the description as well as the code, and the footer counts what it shows', async () => {
  await withCoupons();
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 3 of 3');
  typeSearch('five');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars']));
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1 of 3');
  typeSearch('10OFF');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-10off']));
});

test('one coupon reads Showing 1 of 1 in the footer, as v2 reads it', async () => {
  await db.coupons.insert(couponDocs[0]);
  renderScreen();
  await screen.findByTestId('coupons-row-10off');
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 1 of 1');
});

test('a search that matches nothing says so, and Clear filters brings the rows back', async () => {
  await withCoupons();
  typeSearch('zzz');
  await screen.findByText('No coupons match these filters');
  expect(rowCodes()).toEqual([]);
  expect(screen.getByTestId('no-data-message-title').textContent).toBe('No coupons match these filters');
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  await waitFor(() => expect(rowCodes()).toHaveLength(3));
  expect((screen.getByTestId('search-coupons') as HTMLInputElement).value).toBe('');
});

test('an empty collection shows No coupons yet', async () => {
  renderScreen();
  await screen.findByText('No coupons yet');
  expect(screen.getByTestId('no-data-message-description').textContent).toBe('Coupons you create will appear here.');
});

test('a coupon replicated in after the first render gets its row', async () => {
  await withCoupons();
  await db.coupons.insert({ uuid: 'c-7', id: 7, code: 'fresh', discount_type: 'percent', amount: '15',
    date_created_gmt: '2026-04-01T10:00:00', ...base });
  await waitFor(() => expect(rowCodes()[0]).toBe('coupons-row-fresh'));
  expect(screen.getByTestId('data-table-count').textContent).toBe('Showing 4 of 4');
});

test('the screen never writes to the replicated coupons collection', async () => {
  const writes = (['insert', 'bulkInsert', 'upsert', 'bulkUpsert', 'incrementalUpsert', 'bulkRemove', 'remove'] as const)
    .map(method => vi.spyOn(db.coupons, method));
  await withCoupons();
  writes.forEach(spy => spy.mockClear());
  typeSearch('five');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars']));
  for (const spy of writes) expect(spy).not.toHaveBeenCalled();
});

test('the narrow list shows each code with its badge, amount and type, under a bar with Menu and no Back', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await db.coupons.bulkInsert(couponDocs);
  renderScreen();
  await screen.findByTestId('coupons-row-10off');
  expect(screen.queryAllByTestId(/^coupons-header-/)).toHaveLength(0);
  expect(row('10off').getByText('10off')).not.toBeNull();
  expect(row('10off').getByText('Active')).not.toBeNull();
  expect(row('10off').getByText('Percentage · 10%')).not.toBeNull();
  expect(row('old').getByText('Inactive')).not.toBeNull();
  expect(screen.getByTestId('coupons-menu')).not.toBeNull();
  expect(screen.queryByTestId('coupons-back')).toBeNull();
});

test("a phone row shows the description, then type · amount · Expires day, in v2's order", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await withCoupons();
  const description = screen.getByTestId('coupon-row-description-old');
  expect(description.textContent).toBe('Expired');
  const meta = screen.getByTestId('coupon-row-meta-old');
  // v2 row.tsx: `Expires ${day(...)}`, the store day words; the fixture is UTC midnight, so the day follows the zone.
  expect(meta.textContent).toMatch(/^Fixed Product · \$2\.00 · Expires (Today|Yesterday|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2})$/);
  expect(description.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByTestId('coupon-row-meta-10off').textContent).toBe('Percentage · 10%');
});

// v2 coupons/row.tsx:56-58: the meta reads `${t('coupons.expires')} ${day(date_expires_gmt)}` (use-store-day-label).
test("a phone row's expiry reads v2's day words: Expires Today, else Expires EEE d MMM", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 20, 12));
  try {
    const gmt = (date: Date) => date.toISOString().slice(0, 19);
    await db.coupons.bulkInsert([
      { uuid: 'c-7', id: 7, code: 'today', discount_type: 'percent', amount: '5', date_created_gmt: gmt(new Date(2026, 9, 1, 12)),
        date_expires_gmt: gmt(new Date(2026, 9, 20, 12)), ...base },
      { uuid: 'c-8', id: 8, code: 'later', discount_type: 'percent', amount: '5', date_created_gmt: gmt(new Date(2026, 9, 2, 12)),
        date_expires_gmt: gmt(new Date(2027, 0, 15, 12)), ...base },
    ]);
    renderScreen();
    await screen.findByTestId('coupons-row-today');
    expect(screen.getByTestId('coupon-row-meta-today').textContent).toBe('Percentage · 5% · Expires Today');
    expect(screen.getByTestId('coupon-row-meta-later').textContent).toBe('Percentage · 5% · Expires Fri 15 Jan');
  } finally {
    vi.useRealTimers();
  }
});

function numberOfLinesOf(testID: string): unknown {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as
    { memoizedProps?: { testID?: string; numberOfLines?: unknown }; return?: unknown } | undefined;
  let found: unknown;
  for (; fiber; fiber = fiber.return as typeof fiber) {
    if (fiber.memoizedProps?.testID === testID && fiber.memoizedProps.numberOfLines !== undefined) found = fiber.memoizedProps.numberOfLines;
  }
  return found;
}

// v2 coupons/row.tsx:40-48: the code is one semibold line, and trailing is ActiveBadge then a muted chevronRight.
test("a phone row's code is v2's semibold single line, and the row ends at a muted chevron", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await withCoupons();
  const code = classesOf('coupon-row-code-10off');
  expect(code).toContain('font-semibold');
  expect(code).not.toContain('font-medium');
  expect(numberOfLinesOf('coupon-row-code-10off')).toBe(1);
  // v2 list-row/index.tsx:31,54-65: the row is min-h-14 px-3 py-2.
  for (const cls of ['min-h-14', 'px-3', 'py-2']) expect(classesOf('coupons-row-10off')).toContain(cls);
  expect(classesOf('coupons-row-10off')).not.toContain('px-4');
  const rowEl = screen.getByTestId('coupons-row-10off');
  const chevron = within(rowEl).getByTestId('coupons-row-chevron-10off');
  expect(rowEl.lastElementChild).toBe(chevron);
  expect(classesOf('coupons-row-chevron-10off')).toContain('text-muted-foreground');
});

test('a phone row without a description or an expiry shows neither the line nor "Expires"', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 400, height: 800, scale: 1, fontScale: 1 });
  await db.coupons.bulkInsert([...couponDocs, { uuid: 'c-9', id: 9, code: 'bare', discount_type: 'fixed_cart', amount: '5', description: '', date_created_gmt: '2026-04-01T10:00:00', usage_count: 0, ...base }]);
  renderScreen();
  await screen.findByTestId('coupons-row-bare');
  expect(screen.queryByTestId('coupon-row-description-bare')).toBeNull();
  expect(screen.getByTestId('coupon-row-meta-bare').textContent).toBe('Fixed Cart · $5.00');
  expect(screen.getByTestId('coupons-row-bare').textContent).not.toContain('Expires');
});

test('unmounting unsubscribes from the collection; documents carry no write methods it could call', () => {
  const unsubscribe = vi.fn();
  const docs = couponDocs.map(doc => ({ toJSON: () => doc }));
  const fake = { find: () => ({ $: { subscribe: (next: (found: unknown[]) => void) => { next(docs); return { unsubscribe }; } } }) };
  const { unmount } = renderScreen(fake as unknown as RxCollection);
  expect(rowCodes()).toHaveLength(3);
  expect(unsubscribe).not.toHaveBeenCalled();
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

const pill = (key: string) => screen.getByTestId(`filter-pill-${key}`).textContent;
function choose(key: string, option: string) {
  fireEvent.click(screen.getByTestId(`filter-pill-${key}`));
  fireEvent.click(screen.getByTestId(option));
}
const draft = { uuid: 'c-4', id: 4, code: 'drafty', discount_type: 'fixed_cart', amount: '3', used_by: [], status: 'draft',
  date_created_gmt: '2026-01-15T10:00:00' };

test('the Status chip keeps only the chosen status, reads its label, and its clear brings every coupon back', async () => {
  await db.coupons.insert(draft);
  await withCoupons();
  expect(pill('status')).toBe('Status');
  expect(screen.queryByTestId('filter-pill-remove-status')).toBeNull();
  choose('status', 'coupon-filter-status-draft');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-drafty']));
  expect(pill('status')).toBe('Draft');
  fireEvent.click(screen.getByTestId('filter-pill-remove-status'));
  await waitFor(() => expect(rowCodes()).toHaveLength(4));
  expect(pill('status')).toBe('Status');
});

test('Discount Type keeps only that type, combines with Status, and Clear all turns both off', async () => {
  await db.coupons.insert(draft);
  await withCoupons();
  choose('discount_type', 'coupon-filter-type-fixed_cart');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars', 'coupons-row-drafty']));
  expect(pill('discount_type')).toBe('Fixed Cart Discount');
  expect(screen.queryByTestId('coupons-filter-clear-all')).toBeNull();
  choose('status', 'coupon-filter-status-publish');
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars']));
  fireEvent.click(screen.getByTestId('coupons-filter-clear-all'));
  await waitFor(() => expect(rowCodes()).toHaveLength(4));
  expect(pill('status')).toBe('Status');
  expect(pill('discount_type')).toBe('Discount Type');
  expect(screen.queryByTestId('coupons-filter-clear-all')).toBeNull();
});

test('Expires This month keeps a coupon expiring this month, not next year or never', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 20, 12));
  try {
    const gmt = (date: Date) => date.toISOString().slice(0, 19);
    await db.coupons.bulkInsert([
      { uuid: 'c-5', id: 5, code: 'soon', discount_type: 'percent', amount: '5', date_expires_gmt: gmt(new Date(2026, 9, 10, 12)), ...base },
      { uuid: 'c-6', id: 6, code: 'nextyear', discount_type: 'percent', amount: '5', date_expires_gmt: gmt(new Date(2027, 9, 10, 12)), ...base },
    ]);
    await withCoupons();
    expect(pill('date_expires_gmt')).toBe('Expires');
    fireEvent.click(screen.getByTestId('filter-pill-date_expires_gmt'));
    fireEvent.click(screen.getByTestId('coupon-filter-expires-thisMonth'));
    fireEvent.click(screen.getByTestId('coupons-expires-done'));
    await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-soon']));
    const label = expiresLabel(presetRange('thisMonth', new Date(2026, 9, 20, 12), 'device'), new Date(2026, 9, 20, 12));
    expect(label).toContain(' - ');
    expect(label).not.toContain('31');
    expect(pill('date_expires_gmt')).toBe(label);
    expect(screen.getByTestId('filter-pill-remove-date_expires_gmt')).not.toBeNull();
    fireEvent.click(screen.getByTestId('filter-pill-remove-date_expires_gmt'));
    await waitFor(() => expect(rowCodes()).toHaveLength(5));
    expect(rowCodes()).toEqual(expect.arrayContaining(['coupons-row-soon', 'coupons-row-nextyear']));
    expect(pill('date_expires_gmt')).toBe('Expires');
  } finally {
    vi.useRealTimers();
  }
});

test('Expires calendar pick applies only the selected days after Done', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 20, 12));
  try {
    const gmt = (date: Date) => date.toISOString().slice(0, 19);
    await db.coupons.bulkInsert([
      { uuid: 'c-5', id: 5, code: 'inside', discount_type: 'percent', amount: '5', date_expires_gmt: gmt(new Date(2026, 9, 10, 12)), ...base },
      { uuid: 'c-6', id: 6, code: 'outside', discount_type: 'percent', amount: '5', date_expires_gmt: gmt(new Date(2026, 9, 18, 12)), ...base },
    ]);
    renderScreen();
    await screen.findByTestId('coupons-row-inside');
    fireEvent.click(screen.getByTestId('filter-pill-date_expires_gmt'));
    fireEvent.click(screen.getByTestId('coupons-expires-calendar-day-2026-10-05'));
    fireEvent.click(screen.getByTestId('coupons-expires-calendar-day-2026-10-15'));
    expect(rowCodes()).toHaveLength(2);
    fireEvent.click(screen.getByTestId('coupons-expires-done'));
    await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-inside']));
    expect(screen.queryByTestId('coupons-expires-menu')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('Escape closes the Expires menu and sets no filter', async () => {
  await withCoupons();
  fireEvent.click(screen.getByTestId('filter-pill-date_expires_gmt'));
  expect(screen.getByTestId('coupons-expires-menu')).not.toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByTestId('coupons-expires-menu')).toBeNull();
  expect(pill('date_expires_gmt')).toBe('Expires');
});

test('Expires presets move the draft only, and reopening resets it to Today', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 20, 12));
  try {
    await withCoupons();
    const before = rowCodes();
    fireEvent.click(screen.getByTestId('filter-pill-date_expires_gmt'));
    fireEvent.click(screen.getByTestId('coupon-filter-expires-yesterday'));
    expect(screen.getByTestId('coupon-filter-expires-yesterday').getAttribute('aria-pressed')).toBe('true');
    expect(rowCodes()).toEqual(before);
    expect(pill('date_expires_gmt')).toBe('Expires');
    fireEvent.click(screen.getByTestId('coupons-expires-done'));
    expect(pill('date_expires_gmt')).toBe('Yesterday');
    expect(rowCodes()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('filter-pill-date_expires_gmt'));
    expect(screen.getByTestId('coupon-filter-expires-today').getAttribute('aria-pressed')).toBe('true');
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  [undefined, 'Expires'],
  [{ from: '2026-10-20', to: '2026-10-20' }, 'Today'],
  [{ from: '2026-10-19', to: '2026-10-19' }, 'Yesterday'],
  [{ from: '2026-10-05', to: '2026-10-15' }, '5 Oct - 15 Oct'],
])('expiresLabel(%j) reads %s', (range, expected) => {
  expect(expiresLabel(range, new Date(2026, 9, 20, 12), 'en-GB')).toBe(expected);
});

test('expiresLabel accepts a WordPress locale using the default locale fallback', () => {
  const range = { from: '2026-10-05', to: '2026-10-15' }, now = new Date(2026, 9, 20, 12);
  expect(() => expiresLabel(range, now, 'en_US')).not.toThrow();
  expect(expiresLabel(range, now, 'en_US')).toBe(expiresLabel(range, now));
});

test('a chip with a search that matches nothing shows the empty state, and Clear filters clears both', async () => {
  await withCoupons();
  choose('status', 'coupon-filter-status-publish');
  typeSearch('zzz');
  await screen.findByText('No coupons match these filters');
  fireEvent.click(screen.getByTestId('no-data-message-action'));
  await waitFor(() => expect(rowCodes()).toHaveLength(3));
  expect((screen.getByTestId('search-coupons') as HTMLInputElement).value).toBe('');
  expect(pill('status')).toBe('Status');
  expect(screen.queryByTestId('filter-pill-remove-status')).toBeNull();
});

// v2 coupons/cells/discount-type.tsx:20-24 and status.tsx:20-27 (components/status-filter-cell.tsx:24-32): a row's type
// chip and status set that filter chip (v2 cells/query-filters.test.tsx).
const showStatusColumn = () => vi.stubGlobal('localStorage', {
  getItem: (key: string) => (key === areaColumnsKey('coupons') ? JSON.stringify([{ id: 'status', visible: true }]) : null), setItem: () => {},
});

test("tapping a row's Discount Type chip turns on that Discount Type filter and narrows the list", async () => {
  await db.coupons.insert(draft);
  await withCoupons();
  fireEvent.click(screen.getByTestId('coupon-type-filter-5dollars'));
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars', 'coupons-row-drafty']));
  expect(pill('discount_type')).toBe('Fixed Cart Discount');
  expect(screen.getByTestId('filter-pill-remove-discount_type')).not.toBeNull();
});

test("tapping a row's Status cell turns on that Status filter and narrows the list", async () => {
  showStatusColumn();
  await db.coupons.insert(draft);
  await withCoupons();
  fireEvent.click(screen.getByTestId('coupon-status-filter-drafty'));
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-drafty']));
  expect(pill('status')).toBe('Draft');
});

test('the Status and Discount Type cells are buttons named for the filter they set', async () => {
  showStatusColumn();
  await withCoupons();
  const status = screen.getByTestId('coupon-status-filter-10off');
  expect(status.getAttribute('role')).toBe('button');
  expect(status.getAttribute('aria-label')).toBe('Published');
  expect(status.contains(screen.getByTestId('coupon-status-10off'))).toBe(true);
  const type = screen.getByTestId('coupon-type-filter-10off');
  expect(type.getAttribute('role')).toBe('button');
  expect(type.getAttribute('aria-label')).toBe('Percentage');
});

test('Clear all turns off both filters the cells set', async () => {
  showStatusColumn();
  await db.coupons.insert(draft);
  await withCoupons();
  fireEvent.click(screen.getByTestId('coupon-type-filter-5dollars'));
  await waitFor(() => expect(rowCodes()).toHaveLength(2));
  fireEvent.click(screen.getByTestId('coupon-status-filter-5dollars'));
  await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-5dollars']));
  fireEvent.click(screen.getByTestId('coupons-filter-clear-all'));
  await waitFor(() => expect(rowCodes()).toHaveLength(4));
  expect(pill('status')).toBe('Status');
  expect(pill('discount_type')).toBe('Discount Type');
});

test("at 1280 the table sits on v2's card, with the count under it", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  await withCoupons();
  const surface = screen.getByTestId('coupons-table-surface');
  expect(classesOf('coupons-table-surface')).toEqual(expect.arrayContaining(CARD_CLASSES));
  expect(surface.contains(screen.getByTestId('coupons-body'))).toBe(true);
  expect(surface.contains(screen.getByTestId('data-table-count'))).toBe(false);
});

test("v2's cells: centred on the row with its padding, Amount right on head and cell, Usage centred", async () => {
  await withCoupons();
  for (const id of ['code', 'description', 'date_expires_gmt']) {
    expect(classesOf(`coupons-cell-${id}-10off`)).toEqual(expect.arrayContaining(['justify-center', 'px-3', 'py-1.5']));
  }
  expect(classesOf('coupons-cell-amount-10off')).toContain('items-end');
  expect(classesOf('coupons-head-amount')).toContain('items-end');
  expect(classesOf('coupons-cell-usage_count-10off')).toContain('items-center');
  expect(classesOf('coupons-head-usage_count')).toContain('items-center');
  expect(classesOf('coupons-head-code')).toContain('px-3');
  expect(classesOf('coupons-head-code')).not.toContain('px-4');
  expect(classesOf('coupons-head-code')).not.toContain('items-end');
});

test("an on chip's icon and × take the selected ink, as the catalogue chips'; an off chip's icon keeps its own", async () => {
  await withCoupons();
  const glyph = (testID: string) => screen.getByTestId(testID).querySelector('svg')?.getAttribute('class') ?? '';
  expect(glyph('filter-pill-status')).toBe('text-foreground');
  expect(screen.getByTestId('filter-pill-status').querySelectorAll('svg')).toHaveLength(1);
  choose('status', 'coupon-filter-status-publish');
  await waitFor(() => expect(glyph('filter-pill-status')).toBe('text-selected-foreground'));
  expect(glyph('filter-pill-remove-status')).toBe('text-selected-foreground');
  // v2's clear cell and mark (chip/index.tsx:211-222, :239), as the catalogue chips'.
  expect(classesOf('filter-pill-remove-status'))
    .toEqual(expect.arrayContaining(['min-w-11', '-mr-3', 'items-center', 'justify-center', 'self-stretch']));
  const mark = screen.getByTestId('filter-pill-remove-status').querySelector('svg')!;
  expect([mark.getAttribute('width'), mark.getAttribute('height')]).toEqual(['16', '16']);
});

test("each head is v2's 44 px (ResizeHead's min-h-row), its label centred", async () => {
  await withCoupons();
  const heads = screen.getAllByTestId(/^coupons-head-/);
  expect(heads.length).toBeGreaterThan(0);
  for (const head of heads) {
    expect(classesOf(head.getAttribute('data-testid')!)).toEqual(expect.arrayContaining(['min-h-11', 'justify-center']));
  }
});

// v2 coupons/index.tsx:57-58 and cells/date.tsx: created and modified print use-store-day-label's `day`.
test("Date Created and Date Modified read v2's day words: Today, Yesterday, else EEE d MMM; the expiry keeps its date", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 20, 12));
  const shown = JSON.stringify([{ id: 'date_created_gmt', visible: true }, { id: 'date_modified_gmt', visible: true }]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === areaColumnsKey('coupons') ? shown : null), setItem: () => {} });
  try {
    const gmt = (date: Date) => date.toISOString().slice(0, 19);
    const expires = gmt(new Date(2027, 0, 15, 12));
    await db.coupons.bulkInsert([
      { uuid: 'c-5', id: 5, code: 'fresh', discount_type: 'percent', amount: '5', date_created_gmt: gmt(new Date(2026, 9, 20, 9)),
        date_modified_gmt: gmt(new Date(2026, 9, 19, 18)), ...base },
      { uuid: 'c-6', id: 6, code: 'older', discount_type: 'percent', amount: '5', date_created_gmt: gmt(new Date(2026, 9, 5, 12)),
        date_expires_gmt: expires, ...base },
    ]);
    renderScreen();
    await screen.findByTestId('coupons-row-fresh');
    expect(row('fresh').getByTestId('coupon-date_created_gmt-fresh').textContent).toBe('Today');
    expect(row('fresh').getByTestId('coupon-date_modified_gmt-fresh').textContent).toBe('Yesterday');
    expect(row('older').getByTestId('coupon-date_created_gmt-older').textContent).toBe('Mon 5 Oct');
    expect(row('older').getByTestId('coupon-date_modified_gmt-older').textContent).toBe('');
    expect(row('older').getByTestId('coupon-expiry-older').textContent).toBe(gmtDayText(expires, 'en-US'));
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

// v2 initial-settings.json `coupons`: sortBy date_created_gmt desc; code, date_created_gmt and date_modified_gmt sort.
test('default order is newest created first, and a coupon with no Date Created goes last', async () => {
  await db.coupons.insert({ uuid: 'c-7', id: 7, code: 'nodate', discount_type: 'percent', amount: '1', ...base });
  await withCoupons();
  await screen.findByTestId('coupons-row-nodate');
  expect(rowCodes()).toEqual(['coupons-row-10off', 'coupons-row-5dollars', 'coupons-row-old', 'coupons-row-nodate']);
});

test("tapping Code sorts A→Z, a second tap Z→A, with v2's chevron", async () => {
  await db.coupons.bulkInsert([
    { uuid: 'c-10', id: 10, code: 'Zeta', discount_type: 'percent', amount: '1', date_created_gmt: '2026-04-01T10:00:00', ...base },
    { uuid: 'c-11', id: 11, code: 'alpha', discount_type: 'percent', amount: '1', date_created_gmt: '2025-12-01T10:00:00', ...base },
  ]);
  await withCoupons();
  await screen.findByTestId('coupons-row-Zeta');
  expect(rowCodes()).toEqual(['Zeta', '10off', '5dollars', 'old', 'alpha'].map(code => `coupons-row-${code}`));
  fireEvent.click(screen.getByTestId('data-table-header-code'));
  await waitFor(() => expect(rowCodes()).toEqual(['10off', '5dollars', 'alpha', 'old', 'Zeta'].map(code => `coupons-row-${code}`)));
  expect(screen.getByTestId('data-table-sort-code-asc').contains(screen.getByTestId('coupons-sort-chevron'))).toBe(true);
  fireEvent.click(screen.getByTestId('data-table-header-code'));
  await waitFor(() => expect(rowCodes()).toEqual(['Zeta', 'old', 'alpha', '5dollars', '10off'].map(code => `coupons-row-${code}`)));
  expect(screen.getByTestId('data-table-sort-code-desc').contains(screen.getByTestId('coupons-sort-chevron'))).toBe(true);
  expect(screen.queryByTestId('data-table-sort-code-asc')).toBeNull();
});

test('reopening after two taps on Code keeps Z to A', async () => {
  const { unmount } = await withCoupons();
  fireEvent.click(screen.getByTestId('data-table-header-code'));
  fireEvent.click(screen.getByTestId('data-table-header-code'));
  unmount();
  renderScreen();
  await screen.findByTestId('coupons-row-10off');
  expect(rowCodes()).toEqual(['coupons-row-old', 'coupons-row-5dollars', 'coupons-row-10off']);
});

test('with Date Modified shown, tapping its head orders by date_modified_gmt ascending', async () => {
  const shown = JSON.stringify([{ id: 'date_modified_gmt', visible: true }]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === areaColumnsKey('coupons') ? shown : null), setItem: () => {} });
  try {
    await db.coupons.bulkInsert([
      { ...couponDocs[0], date_modified_gmt: '2026-05-03T10:00:00' },
      { ...couponDocs[1], date_modified_gmt: '2026-05-01T10:00:00' },
      couponDocs[2],
    ]);
    renderScreen();
    await screen.findByTestId('coupons-row-10off');
    expect(rowCodes()).toEqual(['coupons-row-10off', 'coupons-row-5dollars', 'coupons-row-old']);
    fireEvent.click(screen.getByTestId('data-table-header-date_modified_gmt'));
    await waitFor(() => expect(rowCodes()).toEqual(['coupons-row-old', 'coupons-row-5dollars', 'coupons-row-10off']));
    expect(screen.getByTestId('data-table-sort-date_modified_gmt-asc')).not.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the sortable heads tell their sort after each press; the Amount head has no aria-sort', async () => {
  // Date Created, the column sorted at first, is off by default.
  const shown = JSON.stringify([{ id: 'date_created_gmt', visible: true }]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === areaColumnsKey('coupons') ? shown : null), setItem: () => {} });
  try {
    await withCoupons();
    const sorts = () => ['code', 'date_created_gmt', 'amount'].map(id => {
      const head = screen.getByTestId(`coupons-head-${id}`);
      return [head.getAttribute('role'), head.getAttribute('aria-sort')];
    });
    const heads = (...values: (string | null)[]) => values.map(value => ['columnheader', value]);
    expect(sorts()).toEqual(heads('none', 'descending', null));
    fireEvent.click(screen.getByTestId('data-table-header-date_created_gmt'));
    expect(sorts()).toEqual(heads('none', 'ascending', null));
    fireEvent.click(screen.getByTestId('data-table-header-code'));
    expect(sorts()).toEqual(heads('ascending', 'none', null));
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the Amount, Type and Active heads are plain: no sort head', async () => {
  await withCoupons();
  for (const id of ['amount', 'discount_type', 'active', 'description', 'usage_count', 'date_expires_gmt']) {
    expect(screen.queryByTestId(`data-table-header-${id}`)).toBeNull();
  }
  expect(screen.getByTestId('coupons-header-amount').textContent).toBe('Amount');
  expect(screen.getByTestId('data-table-header-code')).not.toBeNull();
});

test("the columns take v2's flex: Active 1.4, Code and Description 2", async () => {
  await withCoupons();
  for (const testID of ['coupons-head-active', 'coupons-cell-active-10off']) {
    expect(classesOf(testID)).toContain('flex-[1.4]');
    expect(classesOf(testID)).not.toContain('w-28');
    expect(classesOf(testID)).not.toContain('flex-none');
  }
  for (const testID of ['coupons-head-code', 'coupons-cell-code-10off', 'coupons-head-description', 'coupons-cell-description-10off']) {
    expect(classesOf(testID)).toContain('flex-[2]');
  }
});

// v2 list-frame/index.tsx:158: the row follows the pointer, not the width.
test("a touch tablet at 1024 gets the touch rows; a mouse at 1024 keeps the table", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1024, height: 768, scale: 1, fontScale: 1 });
  stubMatchMedia({ ...COARSE });
  await withCoupons();
  expect(screen.getByTestId('coupons-row-chevron-10off')).not.toBeNull();
  expect(screen.queryByTestId('coupons-head-code')).toBeNull();
  cleanup();
  stubMatchMedia({ ...FINE });
  renderScreen();
  await screen.findByTestId('coupons-row-10off');
  expect(screen.getByTestId('coupons-head-code')).not.toBeNull();
  expect(screen.queryByTestId('coupons-row-chevron-10off')).toBeNull();
});

// v2 data-table/index.tsx:198-200, :402-407: an empty list mid-sync draws 5 skeleton rows.
function renderSyncing(status: 'syncing' | 'idle') {
  return render(<>
    <CatalogueContext.Provider value={{ catalogue: null, products: [], status }}>
      <CouponsScreen coupons={db.coupons} currency="USD" locale="en_US" onBack={() => {}} />
    </CatalogueContext.Provider>
    <PortalHost />
  </>);
}
const syncingRows = () => screen.queryAllByTestId(/^coupons-syncing-row-/);

test('first sync: an empty coupons collection shows v2\'s 5 placeholder rows, not "No coupons yet"', () => {
  renderSyncing('syncing');
  const rows = screen.getByTestId('coupons-syncing-rows');
  expect(rows.getAttribute('aria-busy')).toBe('true');
  expect(rows.getAttribute('aria-label')).toBe('Loading coupons…');
  expect(syncingRows()).toHaveLength(5);
  expect(within(syncingRows()[0]).queryAllByTestId(/^coupons-syncing-bar-/).map(el => el.getAttribute('data-testid')))
    .toEqual(['active', 'code', 'amount', 'discount_type', 'description', 'usage_count', 'date_expires_gmt']
      .map(id => `coupons-syncing-bar-${id}`));
  expect(screen.queryAllByTestId(/^coupons-head-/)).toHaveLength(0);
  expect(screen.queryByText('No coupons yet')).toBeNull();
});

test('sync idle: an empty coupons collection still shows "No coupons yet"', async () => {
  renderSyncing('idle');
  await screen.findByText('No coupons yet');
  expect(screen.queryByTestId('coupons-syncing-rows')).toBeNull();
});

test('first sync on a touch tablet: 5 placeholder rows of two bars, no table bars', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1024, height: 768, scale: 1, fontScale: 1 });
  stubMatchMedia({ ...COARSE });
  renderSyncing('syncing');
  expect(syncingRows()).toHaveLength(5);
  // react-native-web drops className: read the shape, one column of two bars, and no table cells.
  for (const row of syncingRows()) {
    expect(row.children).toHaveLength(1);
    expect(row.children[0].children).toHaveLength(2);
  }
  expect(screen.queryAllByTestId(/^coupons-syncing-bar-/)).toHaveLength(0);
});

// react-native-web drops a ScrollView's horizontal and contentContainerClassName from the DOM, so read the props of the
// component that took the testID (as product-settings-sheet.test's contentClassesOf).
function scrollerPropsOf(testID: string): Record<string, unknown> {
  const node = screen.getByTestId(testID) as unknown as Record<string, unknown>;
  type ScrollFiber = { memoizedProps?: Record<string, unknown>; return?: ScrollFiber };
  for (let fiber = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!] as ScrollFiber | undefined; fiber; fiber = fiber.return) {
    const props = fiber.memoizedProps ?? {};
    if (props.testID === testID && props.horizontal !== undefined) return props;
  }
  return {};
}

test("at 390 the coupon chips sit on v2's ChipRow: one horizontal scroller, no wrap, inside the gutter row", async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  await withCoupons();
  const scroller = screen.getByTestId('coupons-filter-chips');
  expect(screen.getByTestId('coupons-filter-row').contains(scroller)).toBe(true);
  expect(scroller.contains(screen.getByTestId('filter-pill-status'))).toBe(true);
  const props = scrollerPropsOf('coupons-filter-chips');
  expect(props.horizontal).toBe(true);
  expect(props.showsHorizontalScrollIndicator).toBe(false);
  expect(String(props.contentContainerClassName).split(/\s+/)).toEqual(['items-center', 'gap-2']);
  expect(classesOf('coupons-filter-chips')).not.toContain('flex-wrap');
});

test('a coupon row that throws while it is built shows the bar in place of the list; the search and chips stay', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // A stand-in collection, so the malformed date reaches the screen whatever the collection's schema accepts.
  const docs = [{ toJSON: () => ({ ...couponDocs[0], date_expires_gmt: 1234 }) }];
  const coupons = { find: () => ({ $: { subscribe: (next: (found: typeof docs) => void) => { next(docs); return { unsubscribe() {} }; } } }) };
  renderScreen(coupons as unknown as RxCollection);
  expect(await screen.findByTestId('error-boundary-fallback')).not.toBeNull();
  expect(rowCodes()).toEqual([]);
  expect(screen.getByTestId('search-coupons')).not.toBeNull();
  expect(screen.getByTestId('coupons-filter-row')).not.toBeNull();
});
