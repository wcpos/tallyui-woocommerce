import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import type { WooSiteInfo } from '@tallyui/connector-woocommerce';
import { addPosOrderCollection, recordRegisterFact, registerFactsLogger, type OutboxState, type PosOrder, type RegisterFact } from '@tallyui/pos';
import { addRxPlugin, createRxDatabase, type RxCollection, type RxDatabase } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { BehaviorSubject } from 'rxjs';
import { LogsScreen } from '../components/logs-screen';
import { attachLogStore, logRecordId, logRecordMigrationStrategies, logRecordSchema, type LogCollection, type LogRecord } from '../lib/logs/log-store';
import { IDLE_OUTBOX_STATE, buildDebugInfo, buildLogEntryReport, displayKind, formatDurationMs, formatLogTime, logStats, matchesLogFilter, outboxSyncStats,
  waitsForStore, withoutDrawerFigures, type OutboxSyncStats } from '../lib/logs/log-view';
import { setVerboseDiagnostics } from '../lib/logs/verbose';
import { StoreMoneyContext } from '../lib/money/store-money';
import { OnlineStatusContext } from '../lib/online/online-status';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';
import { SOFTWARE_NAME, SOFTWARE_VERSION } from '../lib/software';

addRxPlugin(RxDBMigrationSchemaPlugin);

const now = () => new Date(2026, 10, 10, 12, 0, 0).getTime();
const storeName = 'Test store';
const siteUrl = 'https://shop.example';
const props = { now, storeName, siteUrl };
let db: RxDatabase;
let collection: LogCollection;
let rows: LogRecord[];
const yesterday = new Date(2026, 10, 9, 12, 0, 0).getTime();
const idle = outboxSyncStats(IDLE_OUTBOX_STATE);
// An outbox state with the given stuck orders, in the order given.
function withStuck(state: Omit<OutboxState, 'sending' | 'stuck'>, orders: { commandId: string; since: number; reason: string }[]): OutboxState {
  return { sending: false, ...state, stuck: { commandIds: orders.map(order => order.commandId),
    since: Math.min(...orders.map(order => order.since)), reason: orders[orders.length - 1].reason, orders } };
}

// react-native-web drops className from the DOM, so read it off the component that took the testID. The node keeps
// the fiber it was created with, which after an update can be the stale alternate: take the one holding its props.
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

beforeEach(async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  vi.stubGlobal('localStorage', memoryStorage());
  db = await createRxDatabase({ name: `logs_screen_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  ({ logs: collection } = await db.addCollections<{ logs: LogCollection }>({
    logs: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } }));
  rows = [
    { id: logRecordId(now(), 3), timestamp: now(), level: 'error', scope: 'tax', message: 'Tax failed' },
    { id: logRecordId(now() - 1000, 2), timestamp: now() - 1000, level: 'warn', scope: 'outbox',
      message: 'Order refused', code: 'refused', durationMs: 1500 },
    { id: logRecordId(now() - 2000, 1), timestamp: now() - 2000, level: 'info', scope: 'sale',
      message: 'Sale ready', outcome: 'ok' },
  ];
  for (const row of [...rows].reverse()) await collection.insert(row);
});

afterEach(async () => {
  act(() => dismissToast());
  cleanup();
  vi.restoreAllMocks();
  await db.close();
  vi.unstubAllGlobals();
});

test('shows the v2 columns with the newest row first', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(screen.getAllByTestId(/^logs-heading-/).map(cell => [cell.getAttribute('data-testid'), cell.textContent]))
    .toEqual([['logs-heading-time', 'Time'], ['logs-heading-level', 'Level'], ['logs-heading-event', 'Event'],
      ['logs-heading-took', 'Took'], ['logs-heading-status', 'Status']]);
  for (const id of ['time', 'level', 'event', 'took', 'status']) {
    expect(classesOf(`logs-heading-${id}`)).toEqual(expect.arrayContaining(['uppercase', 'text-xs', 'text-muted-foreground']));
  }
  expect(classesOf('logs-heading-took')).toContain('text-right');
  expect(classesOf('logs-heading-status')).toContain('text-right');
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid')))
    .toEqual(rows.map(row => `logs-row-${row.id}`));
  expect(screen.getByTestId(`logs-took-${rows[1].id}`).textContent).toBe('1.5 s');
  expect(screen.getByTestId(`logs-code-${rows[1].id}`).textContent).toBe('refused');
  expect(screen.getByTestId(`logs-ok-${rows[2].id}`).textContent).toBe('✓ ok');
  expect(screen.getByTestId(`logs-took-${rows[0].id}`).textContent).toBe('—');
  expect(within(screen.getByTestId(`logs-row-${rows[0].id}`)).getAllByText('—')).toHaveLength(2);
});

test('on a phone the table head is hidden, and a row shows its time and level, then its event, then its scope and duration', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  await screen.findByTestId(`logs-row-sm-${id}`);
  expect(screen.queryAllByTestId(/^logs-heading-/)).toHaveLength(0);
  const time = screen.getByTestId(`logs-time-sm-${id}`);
  const level = screen.getByTestId(`logs-level-sm-${id}`);
  const line = screen.getByTestId(`logs-line-sm-${id}`);
  const event = screen.getByTestId(`logs-event-sm-${id}`);
  expect(time.textContent).toBe(formatLogTime(rows[1].timestamp, now()));
  expect(level.textContent).toBe('warn');
  expect(line.contains(time)).toBe(true);
  expect(line.contains(level)).toBe(true);
  expect(line.contains(event)).toBe(false);
  expect(event.textContent).toBe('Order refused');
  expect(screen.getByTestId(`logs-subline-sm-${id}`).textContent).toBe('outbox·1.5 s');
  expect(screen.getByTestId(`logs-subline-sm-${rows[0].id}`).textContent).toBe('tax');
  expect(screen.queryByTestId(`logs-took-sm-${rows[0].id}`)).toBeNull();
  expect(screen.getByTestId(`logs-code-${id}`).textContent).toBe('refused');
  expect(screen.getByTestId(`logs-ok-${rows[2].id}`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-toggle-${id}`)).toBeNull();
  expect(screen.queryByTestId(`logs-took-${id}`)).toBeNull();
});

test('pressing a phone row opens its detail, indented as v2 does on a phone, and pressing again hides it', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  const row = await screen.findByTestId(`logs-row-sm-${id}`);
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
  fireEvent.click(row);
  expect(screen.getByTestId(`logs-detail-${id}-code`).textContent).toBe('refused');
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(classesOf(`logs-detail-${id}`)).toContain('pl-4');
  expect(classesOf(`logs-detail-${id}`)).not.toContain('ml-42');
  expect(screen.getByTestId(`logs-chevron-${id}-down`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-chevron-${id}-right`)).toBeNull();
  fireEvent.click(row);
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
});

test('an open error detail on a phone has a destructive tone bar at the left edge', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[0].id;
  fireEvent.click(await screen.findByTestId(`logs-row-sm-${id}`));
  expect(screen.getByTestId(`logs-detail-${id}-tone`)).not.toBeNull();
  expect(classesOf(`logs-detail-${id}-tone`)).toEqual(expect.arrayContaining([
    'absolute', 'w-[3px]', 'rounded-full', 'left-0', 'bg-destructive',
  ]));
  expect(classesOf(`logs-detail-${id}-tone`)).not.toContain('-left-4');
  expect(classesOf(`logs-detail-${id}`)).toContain('relative');
});

test('an open warn detail on a phone has a warning tone bar', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  fireEvent.click(await screen.findByTestId(`logs-row-sm-${id}`));
  expect(classesOf(`logs-detail-${id}-tone`)).toContain('bg-warning');
  expect(classesOf(`logs-detail-${id}-tone`)).not.toContain('bg-destructive');
});

test('an open error detail on a wide screen has its tone bar offset to the left', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[0].id;
  await screen.findByTestId(`logs-row-${id}`);
  fireEvent.click(screen.getByTestId(`logs-toggle-${id}`));
  expect(classesOf(`logs-detail-${id}-tone`)).toContain('-left-4');
  expect(classesOf(`logs-detail-${id}-tone`)).not.toContain('left-0');
});

test('an open info detail has no tone bar', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[2].id;
  await screen.findByTestId(`logs-row-${id}`);
  fireEvent.click(screen.getByTestId(`logs-toggle-${id}`));
  expect(screen.getByTestId(`logs-detail-${id}`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-detail-${id}-tone`)).toBeNull();
});

test('off a phone the table head and the table row stay, with no phone row', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  await screen.findByTestId(`logs-row-${id}`);
  for (const heading of ['time', 'level', 'event', 'took', 'status']) {
    expect(screen.getByTestId(`logs-heading-${heading}`)).not.toBeNull();
  }
  expect(screen.getByTestId(`logs-toggle-${id}`)).not.toBeNull();
  expect(screen.getByTestId(`logs-pill-${id}`)).not.toBeNull();
  expect(screen.getByTestId(`logs-took-${id}`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-row-sm-${id}`)).toBeNull();
  fireEvent.click(screen.getByTestId(`logs-toggle-${id}`));
  expect(classesOf(`logs-detail-${id}`)).toContain('ml-42');
});

test('shows a row logged after the page opened', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  const row: LogRecord = { id: logRecordId(now() + 1000, 4), timestamp: now() + 1000,
    level: 'warn', scope: 'outbox', message: 'New log' };
  await act(async () => { await collection.insert(row); });
  await waitFor(() => expect(screen.getByTestId(`logs-row-${row.id}`)).not.toBeNull());
});

test('the Errors and Sync presets filter the rows and the footer count', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  fireEvent.click(screen.getByTestId('logs-chip-errors'));
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${rows[0].id}`]);
  expect(screen.getByTestId('logs-chip-errors').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('logs-chip-all').getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 1 of 3');
  fireEvent.click(screen.getByTestId('logs-chip-sync'));
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${rows[1].id}`]);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 1 of 3');
  fireEvent.click(screen.getByTestId('logs-chip-all'));
  expect(screen.getAllByTestId(/^logs-row-/)).toHaveLength(3);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 3 of 3');
});

const shownRows = () => screen.queryAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'));
const searchFor = (value: string) => fireEvent.change(screen.getByTestId('search-logs'), { target: { value } });

test('the search narrows the rows by message, code and scope with the case ignored, and the footer follows', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(screen.getByTestId('search-logs').getAttribute('placeholder')).toBe('Search Logs');
  searchFor('TAX');
  await waitFor(() => expect(shownRows()).toEqual([`logs-row-${rows[0].id}`]));
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 1 of 1');
  searchFor('OutBox');
  await waitFor(() => expect(shownRows()).toEqual([`logs-row-${rows[1].id}`]));
  searchFor('ED');
  await waitFor(() => expect(shownRows()).toEqual([`logs-row-${rows[0].id}`, `logs-row-${rows[1].id}`]));
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 2 of 2');
});

test('the search combines with the Errors preset, and no match shows the empty text', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  searchFor('ed');
  await waitFor(() => expect(shownRows()).toHaveLength(2));
  fireEvent.click(screen.getByTestId('logs-chip-errors'));
  expect(shownRows()).toEqual([`logs-row-${rows[0].id}`]);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 1 of 2');
  searchFor('nothing like this');
  await waitFor(() => expect(screen.getByTestId('logs-empty').textContent).toBe('No logs found'));
  expect(shownRows()).toEqual([]);
  // v2's Logs empty row is inline: no glyph above the text (empty-state/index.tsx:62).
  expect(within(screen.getByTestId('logs-empty')).queryByTestId('no-data-message-glyph')).toBeNull();
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 0 of 0');
});

test("each row's chevron opens its detail with the row's fields, and pressing again hides it", async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  for (const row of rows) expect(screen.getByTestId(`logs-chevron-${row.id}-right`)).not.toBeNull();
  const id = rows[1].id;
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
  fireEvent.click(screen.getByTestId(`logs-chevron-${id}`));
  expect(screen.getByTestId(`logs-detail-${id}-code`).textContent).toBe('refused');
  expect(screen.getByTestId(`logs-detail-${id}-duration`).textContent).toBe('1.5 s');
  expect(screen.getByTestId(`logs-detail-${id}-log-id`).textContent).toBe(id);
  expect(screen.queryByTestId(`logs-detail-${id}-actor`)).toBeNull();
  expect(screen.queryByTestId(`logs-detail-${rows[0].id}`)).toBeNull();
  fireEvent.click(screen.getByTestId(`logs-chevron-${id}`));
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
  fireEvent.click(screen.getByTestId(`logs-toggle-${id}`));
  expect(screen.getByTestId(`logs-detail-${id}`)).not.toBeNull();
});

test("an error or warn row with a code shows v2's code chip in the destructive tint, and pressing it toggles the row", async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  const chip = await screen.findByTestId(`logs-code-${id}`);
  expect(classesOf(`logs-code-${id}`)).toEqual(expect.arrayContaining(['bg-destructive/15', 'rounded-md', 'px-2', 'py-0.5', 'z-20']));
  expect(classesOf(`logs-code-${id}-label`)).toEqual(expect.arrayContaining(['text-destructive', 'font-mono', 'font-semibold', 'text-xs']));
  expect(chip.getAttribute('role')).toBe('button');
  expect(chip.getAttribute('aria-label')).toBe('refused');
  // react-native-web gives each View z-index 0: the status cell itself sits above the row's z-10 overlay.
  expect(classesOf(`logs-status-${id}`)).toContain('z-20');
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
  fireEvent.click(chip);
  expect(screen.getByTestId(`logs-detail-${id}`)).not.toBeNull();
  fireEvent.click(screen.getByTestId(`logs-code-${id}`));
  expect(screen.queryByTestId(`logs-detail-${id}`)).toBeNull();
});

test("the chevron is v2's right icon while collapsed and its down icon while expanded, with no text glyph", async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[1].id;
  const chevron = await screen.findByTestId(`logs-chevron-${id}`);
  expect(screen.getByTestId(`logs-chevron-${id}-right`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-chevron-${id}-down`)).toBeNull();
  expect(chevron.textContent).not.toMatch(/[›⌄]/);
  expect(classesOf(`logs-chevron-${id}-right`)).toContain('text-muted-foreground/60');
  fireEvent.click(screen.getByTestId(`logs-toggle-${id}`));
  expect(screen.getByTestId(`logs-chevron-${id}-down`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-chevron-${id}-right`)).toBeNull();
  expect(classesOf(`logs-chevron-${id}-down`)).toContain('text-muted-foreground/60');
});

test("each row has v2's hairline rule", async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  for (const row of rows) {
    expect(classesOf(`logs-row-${row.id}`)).toContain('border-border/50');
    expect(classesOf(`logs-row-${row.id}`)).not.toContain('border-border');
  }
});

test("the row's press target is labelled time · level · message, wide and on a phone", async () => {
  const id = rows[1].id;
  const label = `${formatLogTime(rows[1].timestamp, now())} · warn · Order refused`;
  render(<LogsScreen {...props} collection={collection} />);
  expect((await screen.findByTestId(`logs-toggle-${id}`)).getAttribute('aria-label')).toBe(label);
  cleanup();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  expect((await screen.findByTestId(`logs-row-sm-${id}`)).getAttribute('aria-label')).toBe(label);
});

test('the chips are rounded, in v2\'s borderless selected tint and ink when on, and keep aria-pressed as they are pressed', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(classesOf('logs-chip-all')).toEqual(expect.arrayContaining(['rounded-full', 'border-selected', 'bg-selected']));
  expect(classesOf('logs-chip-all')).not.toContain('border-primary');
  expect(classesOf('logs-chip-all-label')).toContain('text-selected-foreground');
  expect(classesOf('logs-chip-sync')).toEqual(expect.arrayContaining(['rounded-full', 'border-border', 'bg-card']));
  expect(classesOf('logs-chip-sync-label')).toContain('text-foreground');
  fireEvent.click(screen.getByTestId('logs-chip-sync'));
  expect(screen.getByTestId('logs-chip-sync').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('logs-chip-all').getAttribute('aria-pressed')).toBe('false');
  expect(classesOf('logs-chip-sync')).toContain('bg-selected');
  expect(classesOf('logs-chip-all')).not.toContain('bg-selected');
  fireEvent.click(screen.getByTestId('logs-chip-verbose'));
  expect(screen.getByTestId('logs-chip-verbose').getAttribute('aria-pressed')).toBe('true');
  expect(classesOf('logs-chip-verbose')).toContain('bg-selected');
});

test('a level pill filters to that level and the kind chip clears it', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-pill-${rows[1].id}`));
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${rows[1].id}`]);
  expect(screen.getByTestId('logs-chip-kind').textContent).toBe('warn ×');
  fireEvent.click(screen.getByTestId('logs-chip-errors'));
  expect(screen.getByTestId('logs-empty').textContent).toBe('No logs found');
  fireEvent.click(screen.getByTestId('logs-chip-kind'));
  expect(screen.queryByTestId('logs-chip-kind')).toBeNull();
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${rows[0].id}`]);
});

test('pressing the active level pill again clears the level filter', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-pill-${rows[1].id}`));
  expect(screen.getByTestId('logs-chip-kind').textContent).toBe('warn ×');
  expect(shownRows()).toEqual([`logs-row-${rows[1].id}`]);
  fireEvent.click(screen.getByTestId(`logs-pill-${rows[1].id}`));
  expect(screen.queryByTestId('logs-chip-kind')).toBeNull();
  expect(shownRows()).toHaveLength(rows.length);
});

test('a row detail Copy copies the whole entry in v2\'s format and confirms', async () => {
  const row: LogRecord = { id: logRecordId(now() - 5000, 9), timestamp: now() - 5000, level: 'warn', scope: 'outbox', message: 'Order refused',
    code: 'refused', outcome: 'failed', durationMs: 1500, actor: { name: 'Ada', role: 'cashier', id: '7' },
    syncRecord: { collection: 'orders', recordId: 'o1', outcome: 'failed', reason: 'HTTP 400' },
    detail: '{"code":"refused","status":400}' };
  await collection.insert(row);
  const copyText = vi.fn().mockResolvedValue(undefined);
  render(<LogsScreen {...props} collection={collection} copyText={copyText} />);
  await screen.findByTestId(`logs-row-${row.id}`);
  fireEvent.click(screen.getByTestId(`logs-toggle-${row.id}`));
  fireEvent.click(screen.getByTestId(`logs-copy-event-${row.id}`));
  await waitFor(() => expect(getToasts().map(({ type, title }) => ({ type, title }))).toEqual([{ type: 'success', title: 'Log entry copied' }]));
  expect(copyText).toHaveBeenCalledTimes(1);
  expect(copyText).toHaveBeenCalledWith(`TallyUI WooCommerce POS log entry — ${new Date(now() - 5000).toISOString()}
Level: warn
Error code: refused
Category: outbox
Actor: Ada (cashier, id 7)
Outcome: failed
Message: Order refused
Request: 1.5 s
Record: orders o1 · failed
Reason: HTTP 400
Log id: ${row.id}
Details:
{
  "code": "refused",
  "status": 400
}`);
});

test('a row detail Copy that fails says so', async () => {
  const row: LogRecord = { id: logRecordId(now() - 5000, 9), timestamp: now() - 5000, level: 'warn', scope: 'outbox', message: 'Order refused',
    code: 'refused', outcome: 'failed', durationMs: 1500, actor: { name: 'Ada', role: 'cashier', id: '7' },
    syncRecord: { collection: 'orders', recordId: 'o1', outcome: 'failed', reason: 'HTTP 400' },
    detail: '{"code":"refused","status":400}' };
  await collection.insert(row);
  render(<LogsScreen {...props} collection={collection} copyText={vi.fn().mockRejectedValue(new Error('denied'))} />);
  await screen.findByTestId(`logs-row-${row.id}`);
  fireEvent.click(screen.getByTestId(`logs-toggle-${row.id}`));
  fireEvent.click(screen.getByTestId(`logs-copy-event-${row.id}`));
  await waitFor(() => expect(getToasts().map(({ type, title }) => ({ type, title }))).toEqual([{ type: 'error', title: "Couldn't copy the log entry" }]));
});

test('a row detail has no Copy without a clipboard', async () => {
  const row: LogRecord = { id: logRecordId(now() - 5000, 9), timestamp: now() - 5000, level: 'warn', scope: 'outbox', message: 'Order refused',
    code: 'refused', outcome: 'failed', durationMs: 1500, actor: { name: 'Ada', role: 'cashier', id: '7' },
    syncRecord: { collection: 'orders', recordId: 'o1', outcome: 'failed', reason: 'HTTP 400' },
    detail: '{"code":"refused","status":400}' };
  await collection.insert(row);
  render(<LogsScreen {...props} collection={collection} copyText={null} />);
  await screen.findByTestId(`logs-row-${row.id}`);
  fireEvent.click(screen.getByTestId(`logs-toggle-${row.id}`));
  expect(screen.queryByTestId(`logs-copy-event-${row.id}`)).toBeNull();
});

test.each(['wide', 'phone'])('the %s subline ends with a repeat badge only for multiple attempts', async width => {
  const phone = width === 'phone';
  if (phone) phoneWidth();
  const id = await logAbout(10, 'o1', { count: 3, lastSeen: now() + 40_000 });
  const single = await logAbout(11, undefined, { count: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  const prefix = phone ? 'logs-times-sm-' : 'logs-times-';
  const badge = await screen.findByTestId(prefix + id);
  const subline = phone ? screen.getByTestId(`logs-subline-sm-${id}`) : screen.getByTestId(`logs-scope-${id}`).parentElement!;
  expect(subline.lastElementChild).toBe(badge);
  expect(subline.textContent).toBe('outbox·Order·×3');
  expect(badge.textContent).toBe('×3');
  expect(classesOf(prefix + id)).toEqual(expect.arrayContaining(['border-transparent', 'bg-muted']));
  expect(screen.queryByTestId(prefix + single)).toBeNull();
  expect(screen.queryByTestId(prefix + rows[0].id)).toBeNull();
});

test('the repeat badge groups large counts using the locale', async () => {
  const id = await logAbout(10, undefined, { count: 1234, lastSeen: now() + 40_000 });
  render(<LogsScreen {...props} collection={collection} />);
  expect((await screen.findByTestId(`logs-times-${id}`)).textContent).toBe(`×${(1234).toLocaleString()}`);
});

test('detail puts the attempt count and both local times directly before Log id only for repeats', async () => {
  const timestamp = now() - 60_000;
  const id = await logAbout(10, undefined, { timestamp, lastSeen: now(), count: 3, detail: '{}' });
  const single = await logAbout(11, undefined, { count: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-toggle-${id}`));
  const attempts = screen.getByTestId(`logs-detail-${id}-attempts`);
  expect(attempts.previousElementSibling?.textContent).toBe('Attempts');
  expect(attempts.textContent).toBe(`3 · ${formatLogTime(timestamp, now())} → ${formatLogTime(now(), now())}`);
  expect(attempts.parentElement!.nextElementSibling).toBe(screen.getByTestId(`logs-detail-${id}-log-id`).parentElement);
  for (const other of [single, rows[0].id]) {
    fireEvent.click(screen.getByTestId(`logs-toggle-${other}`));
    expect(within(screen.getByTestId(`logs-detail-${other}`)).queryByText('Attempts')).toBeNull();
  }
});

test('buildLogEntryReport puts repeated attempts in ISO time just before Log id', () => {
  const row = { ...rows[0], timestamp: Date.parse('2027-01-01T10:00:00.000Z') };
  const lastSeen = row.timestamp + 40_000;
  expect(buildLogEntryReport({ ...row, count: 3, lastSeen }).split('\n').slice(-2)).toEqual([
    'Attempts: 3 (2027-01-01T10:00:00.000Z → 2027-01-01T10:00:40.000Z)', `Log id: ${row.id}`,
  ]);
  for (const single of [row, { ...row, count: 1 }]) {
    expect(buildLogEntryReport(single).split('\n').slice(-2)).toEqual(['Message: Tax failed', `Log id: ${row.id}`]);
  }
});

test('debug info ends the error line with the count and last time only for repeats', () => {
  const line = `  - ${new Date(now()).toISOString()} | - | tax | Tax failed`;
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, verbose: false, sync: idle,
    rows: [{ ...rows[0], count: 3, lastSeen: now() + 40_000 }, rows[0], { ...rows[0], count: 1 }] });
  expect(text.split('\n').filter(item => item.includes('Tax failed'))).toEqual([
    `${line} (×3, last ${new Date(now() + 40_000).toISOString()})`, line, line,
  ]);
});

test('debug info takes the ten latest errors by last occurrence without reordering the input', () => {
  const start = Date.parse('2026-07-20T10:00:00.000Z');
  const errors: LogRecord[] = Array.from({ length: 10 }, (_, i) => ({
    ...rows[0], id: String(10 - i), timestamp: start + (10 - i) * 1000, message: `Error ${10 - i}`,
  }));
  errors.push({ ...rows[0], timestamp: start, code: 'tax_failed', count: 3, lastSeen: start + 40_000 });
  const original = [...errors];
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, verbose: false, sync: idle, rows: errors });
  expect(errors).toEqual(original);
  expect(text.split('Recent errors (10):\n')[1].split('\n\n')[0].split('\n')).toEqual([
    '  - 2026-07-20T10:00:00.000Z | tax_failed | tax | Tax failed (×3, last 2026-07-20T10:00:40.000Z)',
    ...[10, 9, 8, 7, 6, 5, 4, 3, 2].map(n => `  - ${new Date(start + n * 1000).toISOString()} | - | tax | Error ${n}`),
  ]);
});

test('debug info keeps input order for errors with the same last occurrence', () => {
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, verbose: false, sync: idle,
    rows: [{ ...rows[0], id: 'first', timestamp: now() - 1000, count: 2, lastSeen: now(), message: 'First' },
      { ...rows[0], message: 'Second' }] });
  expect(text.split('Recent errors (2):\n')[1].split('\n\n')[0].split('\n')).toEqual([
    `  - ${new Date(now() - 1000).toISOString()} | - | tax | First (×2, last ${new Date(now()).toISOString()})`,
    `  - ${new Date(now()).toISOString()} | - | tax | Second`,
  ]);
});

test('logStats counts a repeat today of an older error as one error and no new events', () => {
  const old = { ...rows[0], timestamp: yesterday, count: 3 };
  expect(logStats([{ ...old, lastSeen: now() }], now())).toEqual({ eventsToday: 0, errorsToday: 1 });
  expect(logStats([{ ...old, lastSeen: yesterday + 1000 }], now())).toEqual({ eventsToday: 0, errorsToday: 0 });
  expect(logStats([{ ...old, level: 'info', lastSeen: now() }], now())).toEqual({ eventsToday: 0, errorsToday: 0 });
});

test('buildLogEntryReport keeps the lines a row has', () => {
  expect(buildLogEntryReport(rows[2])).toBe([
    `${SOFTWARE_NAME} log entry — ${new Date(rows[2].timestamp).toISOString()}`, 'Level: info', 'Category: sale',
    'Outcome: ok', 'Message: Sale ready', `Log id: ${rows[2].id}`,
  ].join('\n'));
  expect(buildLogEntryReport({ ...rows[2], actor: { id: '7' } })).toContain('\nActor: id 7\n');
  expect(buildLogEntryReport({ ...rows[2], detail: 'not json' })).toMatch(/Details:\nnot json$/);
});

test('Copy debug info copies the debug text and confirms', async () => {
  const copyText = vi.fn().mockResolvedValue(undefined);
  render(<LogsScreen {...props} collection={collection} copyText={copyText} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  fireEvent.click(screen.getByTestId('logs-chip-errors'));
  fireEvent.click(screen.getByTestId('logs-copy-debug'));
  await waitFor(() => expect(getToasts().map(({ type, title }) => ({ type, title }))).toEqual([{ type: 'success', title: 'Debug info copied' }]));
  expect(screen.queryByTestId('logs-copy-status')).toBeNull();
  expect(copyText).toHaveBeenCalledTimes(1);
  expect(copyText).toHaveBeenCalledWith(buildDebugInfo({ now: now(), storeName, siteUrl, rows, verbose: false, sync: idle,
    platform: ReactNative.Platform.OS, connectivity: 'online-website-available' }));
});

test('Copy debug info includes the offline connectivity status', async () => {
  const copyText = vi.fn().mockResolvedValue(undefined);
  render(<OnlineStatusContext.Provider value={{ status: 'offline' }}>
    <LogsScreen {...props} collection={collection} copyText={copyText} />
  </OnlineStatusContext.Provider>);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  fireEvent.click(screen.getByTestId('logs-copy-debug'));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringContaining('\nConnectivity: offline\n')));
});

test("Copy debug info's text agrees with the stuck and waiting stats", async () => {
  const sync = outboxSyncStats(withStuck({ pending: 4, rejected: 1 },
    [{ commandId: 'c9', since: now() - 60_000, reason: 'HTTP 500' }]));
  const copyText = vi.fn().mockResolvedValue(undefined);
  render(<LogsScreen {...props} collection={collection} copyText={copyText} sync={sync} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(screen.getByTestId('logs-stat-stuck').textContent).toBe('2stuck records');
  expect(screen.getByTestId('logs-stat-waiting').textContent).toBe('4changes waiting to send');
  fireEvent.click(screen.getByTestId('logs-copy-debug'));
  await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
  const text = copyText.mock.calls[0][0] as string;
  expect(text).toContain('\nStuck records: 2\nChanges waiting to send: 4\n');
  expect(text.endsWith(['Stuck records (2):', `  - ${new Date(now() - 60_000).toISOString()} | failing | c9 | HTTP 500`,
    '  - 1 refused by the store: see Store health'].join('\n'))).toBe(true);
});

test('a failed copy says so', async () => {
  render(<LogsScreen {...props} collection={collection} copyText={vi.fn().mockRejectedValue(new Error('denied'))} />);
  fireEvent.click(screen.getByTestId('logs-copy-debug'));
  await waitFor(() => expect(getToasts().map(({ type, title }) => ({ type, title }))).toEqual([{ type: 'error', title: "Couldn't copy debug info" }]));
  expect(screen.queryByTestId('logs-copy-status')).toBeNull();
});

test('hides Copy debug info when there is no clipboard', () => {
  render(<LogsScreen {...props} collection={collection} copyText={null} />);
  expect(screen.queryByTestId('logs-copy-debug')).toBeNull();
});

const platform = 'ios';
const connectivity = 'online-website-unavailable';

test("buildDebugInfo lists the store, today's counts, verbose diagnostics and the recent errors", () => {
  const debugRows: LogRecord[] = [
    { ...rows[0], code: 'tax_failed' },
    { ...rows[1], level: 'error', code: undefined },
    { ...rows[2], level: 'warn' },
    { id: logRecordId(yesterday, 4), timestamp: yesterday, level: 'error', scope: 'sale', message: 'Old error' },
  ];
  expect(buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: debugRows, verbose: false, sync: idle })).toBe([
    `${SOFTWARE_NAME} debug info — ${new Date(now()).toISOString()}`,
    `App version: ${SOFTWARE_VERSION}`, 'Platform: ios', 'WordPress: unknown', 'WooCommerce: unknown', 'WCPOS: unknown',
    `Store: ${storeName}`, `Site: ${siteUrl}`,
    'Connectivity: online-website-unavailable', 'Last sync tick: none yet',
    'Events today: 3', 'Errors today: 2', 'Stuck records: 0', 'Changes waiting to send: 0', 'Verbose diagnostics: off',
    '', 'Recent errors (3):',
    `  - ${new Date(now()).toISOString()} | tax_failed | tax | Tax failed`,
    `  - ${new Date(now() - 1000).toISOString()} | - | outbox | Order refused`,
    `  - ${new Date(yesterday).toISOString()} | - | sale | Old error`,
    '', 'Stuck records (0):', '  none',
  ].join('\n'));
  expect(buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [rows[1], rows[2]], verbose: false, sync: idle }))
    .toMatch(/Recent errors \(0\):\n  none\n\nStuck records \(0\):\n  none$/);
  expect(buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: true, sync: idle }))
    .toContain('Errors today: 0\nStuck records: 0\nChanges waiting to send: 0\nVerbose diagnostics: on\n');
});

test("buildDebugInfo names the store's versions after the platform and the last check after connectivity", () => {
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: false, sync: idle,
    siteInfo: { wordpress: '6.9', woocommerce: '10.4.2', wcpos: '2.0.11', wcposPro: '2.0.8' },
    lastCheck: { atMs: now() - 30_000 } });
  expect(text.split('\n').slice(1, 11)).toEqual([
    `App version: ${SOFTWARE_VERSION}`, 'Platform: ios',
    'WordPress: 6.9', 'WooCommerce: 10.4.2', 'WCPOS: 2.0.11', 'WCPOS Pro: 2.0.8',
    `Store: ${storeName}`, `Site: ${siteUrl}`, 'Connectivity: online-website-unavailable',
    `Last sync tick: ${new Date(now() - 30_000).toISOString()}`,
  ]);
  expect(text.split('\n')[11]).toBe('Events today: 0');
});

test('buildDebugInfo has no Pro line without a Pro version, and a missing version reads unknown', () => {
  const build = (siteInfo: WooSiteInfo) => buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [],
    verbose: false, sync: idle, siteInfo, lastCheck: null });
  expect(build({ woocommerce: '10.4.2' })).toContain(
    `\nPlatform: ios\nWordPress: unknown\nWooCommerce: 10.4.2\nWCPOS: unknown\nStore: ${storeName}\n`);
  expect(build({ wordpress: '6.9', wcpos: '2.0.11' })).toContain(
    `\nPlatform: ios\nWordPress: 6.9\nWooCommerce: unknown\nWCPOS: 2.0.11\nStore: ${storeName}\n`);
  expect(build({})).toContain('\nLast sync tick: none yet\n');
});

test('the copy has the given versions and the last check as it stands at the press, and is made during the press', () => {
  const copyText = vi.fn().mockResolvedValue(undefined);
  let tick: { atMs: number; status: 'ok' | 'error' } = { atMs: now() - 60_000, status: 'ok' };
  const runner = { nextDueAtMs$: new BehaviorSubject<number | undefined>(now() + 42_000), lastTick: () => tick };
  render(<LogsScreen {...props} collection={collection} copyText={copyText} runner={runner}
    siteInfo={{ wordpress: '6.9', woocommerce: '10.4.2', wcpos: '2.0.11' }} />);
  tick = { atMs: now() - 5000, status: 'error' };
  fireEvent.click(screen.getByTestId('logs-copy-debug'));
  // No awaited turn between the press and this: the browser would refuse a later copy.
  expect(copyText).toHaveBeenCalledTimes(1);
  const text = copyText.mock.calls[0][0] as string;
  expect(text).toContain('\nWordPress: 6.9\nWooCommerce: 10.4.2\nWCPOS: 2.0.11\nStore: ');
  expect(text).toContain(`\nLast sync tick: ${new Date(now() - 5000).toISOString()}\n`);
});

test('buildDebugInfo prints the outbox stats it is given, with the refused line, not records derived from rows', () => {
  const sync = outboxSyncStats(withStuck({ pending: 5, rejected: 3 }, [
    { commandId: 'c2', since: now() - 1000, reason: 'HTTP 503' },
    { commandId: 'c1', since: now() - 2000, reason: 'HTTP 500' },
  ]));
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: false, sync });
  expect(text).toContain('Errors today: 0\nStuck records: 5\nChanges waiting to send: 5\nVerbose diagnostics: off\n');
  expect(text.endsWith(['', '', 'Stuck records (5):',
    `  - ${new Date(now() - 2000).toISOString()} | failing | c1 | HTTP 500`,
    `  - ${new Date(now() - 1000).toISOString()} | failing | c2 | HTTP 503`,
    '  - 3 refused by the store: see Store health',
  ].join('\n'))).toBe(true);
  expect(buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: false,
    sync: outboxSyncStats({ pending: 0, rejected: 2, sending: false }) }))
    .toMatch(/\nStuck records \(2\):\n  - 2 refused by the store: see Store health$/);
  const failedRow: LogRecord = { id: 'f', timestamp: now(), level: 'warn', scope: 'outbox', message: 'Refused',
    syncRecord: { collection: 'pos_orders', recordId: 'o3', outcome: 'failed' } };
  expect(buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [failedRow], verbose: false, sync: idle }))
    .toMatch(/\nStuck records: 0\nChanges waiting to send: 0\n[\s\S]*\nStuck records \(0\):\n  none$/);
});

const oneFails = [{ commandId: 'c1', since: now() - 2000, reason: 'status_500' }];
const refusedLine = '  - 1 refused by the store: see Store health';
test.each([
  { name: 'one waits', state: { pending: 1, sending: false }, stuck: 1,
    lines: ["  - 1 waiting: the store's settings could not be read"] },
  { name: 'two wait, one of them failing, and one is refused', state: withStuck({ pending: 2, rejected: 1 }, oneFails), stuck: 3,
    lines: ["  - 2 waiting: the store's settings could not be read",
      `  - ${new Date(now() - 2000).toISOString()} | failing | c1 | status_500`, refusedLine] },
  { name: 'one waits offline', offline: true, state: { pending: 1, sending: false }, stuck: 0, lines: ['  none'] },
  { name: 'one waits offline and one is refused', offline: true, state: { pending: 1, rejected: 1, sending: false }, stuck: 1,
    lines: [refusedLine] },
  { name: 'nothing waits', state: IDLE_OUTBOX_STATE, stuck: 0, lines: ['  none'] },
])("Logs and the debug info while the store's settings are unread: $name", ({ state, offline, stuck, lines }) => {
  const sync = outboxSyncStats(state, undefined, waitsForStore({ enabled: true, storeUnread: true, ...(offline && { offline }) }));
  expect(sync).toMatchObject({ waiting: state.pending, stuck });
  // Without a wait that counts, exactly the object of a till that has read the store.
  if (offline || !state.pending) expect(sync).toStrictEqual(outboxSyncStats(state));
  else expect(sync.storeWaits).toBe(true);
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: false, sync });
  expect(text).toContain(`\nStuck records: ${stuck}\nChanges waiting to send: ${state.pending}\n`);
  expect(text.endsWith(['', `Stuck records (${stuck}):`, ...lines].join('\n'))).toBe(true);
});

test('buildDebugInfo lists at most 10 failing orders under the full count', () => {
  const orders = Array.from({ length: 11 }, (_, i) => ({ commandId: `c${i}`, since: now() - (11 - i) * 1000,
    reason: `Failing ${i}` })).reverse();
  const text = buildDebugInfo({ now: now(), platform, storeName, siteUrl, connectivity, rows: [], verbose: false,
    sync: outboxSyncStats(withStuck({ pending: 11 }, orders)) });
  expect(text).toContain('\nStuck records: 11\nChanges waiting to send: 11\n');
  const section = text.slice(text.indexOf('Stuck records (11):\n') + 'Stuck records (11):\n'.length).split('\n');
  expect(section).toHaveLength(10);
  expect(section.every(line => line.startsWith('  - ') && line.includes(' | failing | c'))).toBe(true);
  expect(section[0]).toContain('| c0 | Failing 0');
  expect(section[9]).toContain('| c9 | Failing 9');
  expect(text).not.toContain('| c10 |');
});

test('outboxSyncStats counts pending as waiting, rejected plus stuck as stuck, and lists the failing oldest first', () => {
  const sales = withStuck({ pending: 3, rejected: 2 }, [
    { commandId: 'new', since: now() - 1000, reason: 'HTTP 503' },
    { commandId: 'old', since: now() - 5000, reason: 'HTTP 500' },
  ]);
  const expected: OutboxSyncStats = { waiting: 3, stuck: 4, rejected: 2, failing: [
    { commandId: 'old', since: now() - 5000, reason: 'HTTP 500' },
    { commandId: 'new', since: now() - 1000, reason: 'HTTP 503' },
  ] };
  expect(outboxSyncStats(sales)).toEqual(expected);
  expect(outboxSyncStats(sales, IDLE_OUTBOX_STATE)).toEqual(expected);
  expect(outboxSyncStats(sales, { pending: 1, rejected: 1, sending: false }))
    .toEqual({ ...expected, waiting: 4, stuck: 5, rejected: 3 });
  expect(outboxSyncStats(IDLE_OUTBOX_STATE)).toEqual({ waiting: 0, stuck: 0, rejected: 0, failing: [] });
});


const actor = { id: '7', name: 'Jane', role: 'cashier' };

test('Actions matches only rows whose actor names someone, and debug ones only while verbose is on', () => {
  const action: LogRecord = { id: 'a', timestamp: now(), level: 'info', scope: 'register-facts', message: 'Drawer opened', actor };
  expect(matchesLogFilter(action, 'actions')).toBe(true);
  expect(matchesLogFilter({ ...action, actor: { name: 'Jane' } }, 'actions')).toBe(true);
  expect(matchesLogFilter(rows[2], 'actions')).toBe(false);
  expect(matchesLogFilter({ ...action, actor: { role: 'cashier' } }, 'actions')).toBe(false);
  expect(matchesLogFilter({ ...action, level: 'debug' }, 'actions')).toBe(false);
  expect(matchesLogFilter({ ...action, level: 'debug' }, 'actions', undefined, true)).toBe(true);
  expect(matchesLogFilter(action, 'actions', 'warn')).toBe(false);
});

test('a debug row matches All and Sync only while verbose is on, and never Errors', () => {
  const debugRow: LogRecord = { id: 'd', timestamp: now(), level: 'debug', scope: 'outbox', message: 'Detail' };
  for (const preset of ['all', 'sync', 'errors'] as const) expect(matchesLogFilter(debugRow, preset)).toBe(false);
  expect(matchesLogFilter(debugRow, 'all', undefined, true)).toBe(true);
  expect(matchesLogFilter(debugRow, 'sync', undefined, true)).toBe(true);
  expect(matchesLogFilter(debugRow, 'errors', undefined, true)).toBe(false);
  expect(matchesLogFilter({ ...debugRow, scope: 'sale' }, 'sync', undefined, true)).toBe(false);
  expect(matchesLogFilter(debugRow, 'all', 'debug', true)).toBe(true);
  expect(matchesLogFilter(rows[0], 'errors', undefined, true)).toBe(true);
});

test("logStats counts today's events and errors only", () => {
  const old: LogRecord = { id: 'y', timestamp: yesterday, level: 'error', scope: 'sale', message: 'Old error' };
  const midnight: LogRecord = { ...old, id: 'm', timestamp: new Date(2026, 10, 10, 0, 0, 0).getTime() };
  expect(logStats([...rows, old, midnight], now())).toEqual({ eventsToday: 4, errorsToday: 2 });
  expect(logStats([old], now())).toEqual({ eventsToday: 0, errorsToday: 0 });
  expect(logStats([{ ...rows[0], timestamp: now(), level: 'debug' }], now())).toEqual({ eventsToday: 0, errorsToday: 0 });
});

test("the stat strip shows today's events and errors, and yesterday's rows are not counted", async () => {
  await collection.insert({ id: logRecordId(yesterday, 0), timestamp: yesterday, level: 'error', scope: 'sale', message: 'Old error' });
  render(<LogsScreen {...props} collection={collection} copyText={vi.fn()} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  const strip = screen.getByTestId('logs-stats');
  expect(within(strip).getByTestId('logs-stat-events').textContent).toBe('3events today');
  expect(within(strip).getByTestId('logs-stat-errors').textContent).toBe('1errors today');
  expect(within(strip).getByTestId('logs-copy-debug')).not.toBeNull();
});

test('pressing errors today selects the Errors chip, and its value reads destructive', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(classesOf('logs-stat-errors-value')).toContain('text-destructive');
  expect(classesOf('logs-stat-events-value')).not.toContain('text-destructive');
  fireEvent.click(screen.getByTestId('logs-stat-errors'));
  expect(screen.getByTestId('logs-chip-errors').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${rows[0].id}`]);
  fireEvent.click(screen.getByTestId('logs-stat-events'));
  expect(screen.getByTestId('logs-chip-all').getAttribute('aria-pressed')).toBe('true');
});

test('errors today is not destructive at 0', async () => {
  await collection.find({ selector: { level: 'error' } }).remove();
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[1].id}`);
  expect(screen.getByTestId('logs-stat-errors').textContent).toBe('0errors today');
  expect(classesOf('logs-stat-errors-value')).not.toContain('text-destructive');
});

test('the verbose chip toggles, and a stored debug row shows under All only while it is on', async () => {
  const debugRow: LogRecord = { id: logRecordId(now() + 1000, 9), timestamp: now() + 1000, level: 'debug', scope: 'sale', message: 'Detail' };
  await collection.insert(debugRow);
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  const chip = () => screen.getByTestId('logs-chip-verbose');
  expect(chip().textContent).toBe('Verbose diagnostics: off');
  expect(chip().getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByTestId(`logs-row-${debugRow.id}`)).toBeNull();
  expect(screen.getByTestId('logs-stat-events').textContent).toBe('3events today');
  fireEvent.click(chip());
  expect(chip().textContent).toBe('Verbose diagnostics: on');
  expect(chip().getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId(`logs-row-${debugRow.id}`)).not.toBeNull();
  expect(screen.getByTestId('logs-stat-events').textContent).toBe('3events today');
  fireEvent.click(screen.getByTestId('logs-chip-errors'));
  expect(screen.queryByTestId(`logs-row-${debugRow.id}`)).toBeNull();
  fireEvent.click(screen.getByTestId('logs-chip-all'));
  fireEvent.click(chip());
  expect(chip().textContent).toBe('Verbose diagnostics: off');
  expect(chip().getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByTestId(`logs-row-${debugRow.id}`)).toBeNull();
});

test('the verbose chip turns itself off when the 24 h lapse while the page is open', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    let clock = now();
    setVerboseDiagnostics(true, clock);
    render(<LogsScreen {...props} now={() => clock} collection={collection} />);
    expect(screen.getByTestId('logs-chip-verbose').textContent).toBe('Verbose diagnostics: on');
    clock += 24 * 60 * 60 * 1000 + 1;
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByTestId('logs-chip-verbose').textContent).toBe('Verbose diagnostics: off');
  } finally {
    vi.useRealTimers();
  }
});

test('the chips are All, Actions, Errors and Sync, and Actions lists only the rows with an actor', async () => {
  const action: LogRecord = { id: logRecordId(now() + 1000, 5), timestamp: now() + 1000, level: 'info',
    scope: 'register-facts', message: 'Drawer opened', actor };
  await collection.insert(action);
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${action.id}`);
  expect(screen.getAllByTestId(/^logs-chip-(all|actions|errors|sync)$/).map(chip => [chip.getAttribute('data-testid'), chip.textContent]))
    .toEqual([['logs-chip-all', 'All'], ['logs-chip-actions', 'Actions'], ['logs-chip-errors', 'Errors'], ['logs-chip-sync', 'Sync']]);
  fireEvent.click(screen.getByTestId('logs-chip-actions'));
  expect(screen.getByTestId('logs-chip-actions').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getAllByTestId(/^logs-row-/).map(row => row.getAttribute('data-testid'))).toEqual([`logs-row-${action.id}`]);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 1 of 4');
});

test('stuck records shows the outbox count with no log rows at all, reads destructive, and pressing it selects Sync', async () => {
  await collection.find().remove();
  render(<LogsScreen {...props} collection={collection}
    sync={outboxSyncStats({ pending: 2, rejected: 1, sending: false })} />);
  await screen.findByTestId('logs-empty');
  expect(screen.getByTestId('logs-stat-stuck').textContent).toBe('1stuck records');
  expect(classesOf('logs-stat-stuck-value')).toContain('text-destructive');
  fireEvent.click(screen.getByTestId('logs-stat-stuck'));
  expect(screen.getByTestId('logs-chip-sync').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('logs-chip-errors').getAttribute('aria-pressed')).toBe('false');
});

test('stuck records reads success at 0, and a failed syncRecord row does not count', async () => {
  await collection.insert({ id: logRecordId(now() + 1000, 6), timestamp: now() + 1000, level: 'warn', scope: 'outbox',
    message: 'Order refused', syncRecord: { collection: 'pos_orders', recordId: 'o1', outcome: 'failed' } });
  render(<LogsScreen {...props} collection={collection} sync={idle} />);
  await screen.findByTestId(`logs-row-${logRecordId(now() + 1000, 6)}`);
  expect(screen.getByTestId('logs-stat-stuck').textContent).toBe('0stuck records');
  expect(classesOf('logs-stat-stuck-value')).toContain('text-success');
});

test('changes waiting to send shows sync.waiting, reads by its count, is not pressable, and both stats are absent without sync', async () => {
  const waiting = (pending: number): OutboxSyncStats => outboxSyncStats({ pending, sending: false });
  const { rerender } = render(<LogsScreen {...props} collection={collection} sync={waiting(2)} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(screen.getByTestId('logs-stat-waiting').textContent).toBe('2changes waiting to send');
  expect(classesOf('logs-stat-waiting-value')).toContain('text-destructive');
  expect(screen.getByTestId('logs-stat-waiting').getAttribute('role')).toBeNull();
  expect(screen.getByTestId('logs-stat-stuck').getAttribute('role')).toBe('button');
  expect(screen.getAllByTestId(/^logs-stat-[a-z]+$/).map(stat => stat.getAttribute('data-testid')))
    .toEqual(['logs-stat-events', 'logs-stat-errors', 'logs-stat-stuck', 'logs-stat-waiting']);
  rerender(<LogsScreen {...props} collection={collection} sync={waiting(0)} />);
  expect(screen.getByTestId('logs-stat-waiting').textContent).toBe('0changes waiting to send');
  expect(classesOf('logs-stat-waiting-value')).toContain('text-success');
  rerender(<LogsScreen {...props} collection={collection} />);
  expect(screen.queryByTestId('logs-stat-waiting')).toBeNull();
  expect(screen.queryByTestId('logs-stat-stuck')).toBeNull();
});


test('the footer says when the next check is due, from the runner', async () => {
  const runner = { nextDueAtMs$: new BehaviorSubject<number | undefined>(now() + 42_000) };
  render(<LogsScreen {...props} collection={collection} runner={runner} />);
  await screen.findByTestId(`logs-row-${rows[0].id}`);
  expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes · next check ~42 s');
  expect(classesOf('logs-status-line-dot')).toEqual(expect.arrayContaining(['bg-success', 'size-1.5']));
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 3 of 3');
});

test('a re-armed runner moves the line, in minutes past 90 s', () => {
  const subject = new BehaviorSubject<number | undefined>(now() + 42_000);
  render(<LogsScreen {...props} collection={collection} runner={{ nextDueAtMs$: subject }} />);
  act(() => subject.next(now() + 180_000));
  expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes · next check ~3 min');
});

test('an overdue check reads only Watching for changes', () => {
  const runner = { nextDueAtMs$: new BehaviorSubject<number | undefined>(now() - 1) };
  render(<LogsScreen {...props} collection={collection} runner={runner} />);
  expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes');
});

test('no runner draws no status line; before the first check it reads First check pending…', () => {
  const subject = new BehaviorSubject<number | undefined>(undefined);
  const { rerender } = render(<LogsScreen {...props} collection={collection} />);
  expect(screen.queryByTestId('logs-status-line')).toBeNull();
  rerender(<LogsScreen {...props} collection={collection} runner={{ nextDueAtMs$: subject }} />);
  // v2 logs/index.tsx:85-89, health.database.first_check_pending.
  expect(screen.getByTestId('logs-status-line-label').textContent).toBe('First check pending…');
  expect(classesOf('logs-status-line-dot')).toEqual(expect.arrayContaining(['bg-success', 'size-1.5']));
  act(() => subject.next(now() + 42_000));
  expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes · next check ~42 s');
});

test('the countdown follows the 5 s clock', () => {
  let t = now();
  const clock = () => t;
  const runner = { nextDueAtMs$: new BehaviorSubject<number | undefined>(t + 42_000) };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    render(<LogsScreen {...props} collection={collection} now={clock} runner={runner} />);
    expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes · next check ~42 s');
    t += 10_000;
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByTestId('logs-status-line-label').textContent).toBe('Watching for changes · next check ~32 s');
  } finally {
    vi.useRealTimers();
  }
});

test('formatDurationMs follows v2', () => {
  expect(formatDurationMs(999)).toBe('999 ms');
  expect(formatDurationMs(1500)).toBe('1.5 s');
  expect(formatDurationMs(61000)).toBe('1m 01s');
  expect(formatDurationMs(undefined)).toBeNull();
  expect(formatDurationMs(-1)).toBeNull();
  expect(formatDurationMs(NaN)).toBeNull();
});

// v2 displayKind (logs/logs-logic.ts:64-80): severity, then actor, then debug, then the sync domain, then the level.
test('displayKind ranks severity over an actor, an actor over debug, and debug over the sync domain', () => {
  const base: LogRecord = { id: 'k', timestamp: now(), level: 'info', scope: 'sale', message: 'Row' };
  expect(displayKind({ ...base, level: 'error', actor })).toBe('error');
  expect(displayKind({ ...base, level: 'warn', actor, scope: 'outbox' })).toBe('warn');
  expect(displayKind({ ...base, actor })).toBe('action');
  expect(displayKind({ ...base, level: 'debug', scope: 'sync' })).toBe('debug');
  expect(displayKind({ ...base, scope: 'outbox' })).toBe('sync');
  expect(displayKind({ ...base, scope: 'register-commands' })).toBe('sync');
  expect(displayKind(base)).toBe('info');
  expect(displayKind({ ...base, actor: { role: 'cashier' } })).toBe('info');
});

const actionRow: LogRecord = { id: logRecordId(now() + 2000, 8), timestamp: now() + 2000, level: 'info',
  scope: 'register-facts', message: 'Drawer opened', outcome: 'ok', actor };
const syncRow: LogRecord = { id: logRecordId(now() + 1000, 7), timestamp: now() + 1000, level: 'info',
  scope: 'outbox', message: 'Order sent' };

test('an actor row reads action with the primary dot and a sync-scope row reads sync with the info dot, wide and on a phone', async () => {
  await collection.bulkInsert([actionRow, syncRow]);
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-pill-${actionRow.id}`);
  expect(screen.getByTestId(`logs-pill-${actionRow.id}`).textContent).toBe('action');
  expect(classesOf(`logs-pill-${actionRow.id}-dot`)).toContain('bg-primary');
  expect(screen.getByTestId(`logs-pill-${syncRow.id}`).textContent).toBe('sync');
  expect(classesOf(`logs-pill-${syncRow.id}-dot`)).toContain('bg-info');
  expect(screen.getByTestId(`logs-pill-${rows[2].id}`).textContent).toBe('info');
  expect(classesOf(`logs-pill-${rows[2].id}-dot`)).toContain('bg-muted-foreground');
  expect(screen.getByTestId(`logs-toggle-${actionRow.id}`).getAttribute('aria-label')).toContain(' · action · Drawer opened');
  cleanup();
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-level-sm-${actionRow.id}`);
  expect(screen.getByTestId(`logs-level-sm-${actionRow.id}`).textContent).toBe('action');
  expect(classesOf(`logs-level-sm-${actionRow.id}-dot`)).toContain('bg-primary');
  expect(screen.getByTestId(`logs-level-sm-${syncRow.id}`).textContent).toBe('sync');
  expect(classesOf(`logs-level-sm-${syncRow.id}-dot`)).toContain('bg-info');
  expect(screen.getByTestId(`logs-row-sm-${syncRow.id}`).getAttribute('aria-label')).toContain(' · sync · Order sent');
});

test('an action row with outcome ok shows ✓ ok, and a sync row with outcome ok does not', async () => {
  await collection.bulkInsert([actionRow, { ...syncRow, outcome: 'ok' }]);
  render(<LogsScreen {...props} collection={collection} />);
  expect((await screen.findByTestId(`logs-ok-${actionRow.id}`)).textContent).toBe('✓ ok');
  expect(screen.getByTestId(`logs-row-${syncRow.id}`)).not.toBeNull();
  expect(screen.queryByTestId(`logs-ok-${syncRow.id}`)).toBeNull();
});

test('tapping an action pill leaves only action rows behind the action chip, and tapping it again clears it', async () => {
  await collection.bulkInsert([actionRow, syncRow]);
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-pill-${actionRow.id}`));
  expect(shownRows()).toEqual([`logs-row-${actionRow.id}`]);
  expect(screen.getByTestId('logs-chip-kind').textContent).toBe('action ×');
  expect(screen.getByTestId(`logs-pill-${actionRow.id}`).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByTestId(`logs-pill-${actionRow.id}`));
  expect(screen.queryByTestId('logs-chip-kind')).toBeNull();
  expect(shownRows()).toHaveLength(rows.length + 2);
});

test('the Sync preset with verbose on keeps debug sync rows, and the sync pill leaves them out', async () => {
  const debugSync: LogRecord = { id: logRecordId(now() + 3000, 9), timestamp: now() + 3000, level: 'debug',
    scope: 'sync', message: 'Pull deferred' };
  await collection.bulkInsert([syncRow, debugSync]);
  setVerboseDiagnostics(true, now());
  render(<LogsScreen {...props} collection={collection} />);
  await screen.findByTestId(`logs-row-${debugSync.id}`);
  fireEvent.click(screen.getByTestId('logs-chip-sync'));
  expect(shownRows()).toEqual([`logs-row-${debugSync.id}`, `logs-row-${syncRow.id}`, `logs-row-${rows[1].id}`]);
  expect(screen.getByTestId(`logs-pill-${debugSync.id}`).textContent).toBe('debug');
  fireEvent.click(screen.getByTestId(`logs-pill-${syncRow.id}`));
  expect(shownRows()).toEqual([`logs-row-${syncRow.id}`]);
  expect(screen.getByTestId('logs-chip-kind').textContent).toBe('sync ×');
});

// v2 logs/row-detail.tsx:148-155 (HelpLink) and core.json:2106 "Help — {code}".
test("an expanded coded row links Help — SYNC121 to that code's docs page", async () => {
  const open = vi.spyOn(ReactNative.Linking, 'openURL').mockResolvedValue(true);
  const coded: LogRecord = { id: logRecordId(now() - 500, 4), timestamp: now() - 500, level: 'warn', scope: 'connectivity',
    message: 'Store unreachable', code: 'SYNC121' };
  await collection.insert(coded);
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-chevron-${coded.id}`));
  const link = screen.getByTestId('logs-help-SYNC121');
  expect(link.textContent).toBe('Help — SYNC121');
  fireEvent.click(link);
  expect(open).toHaveBeenCalledExactlyOnceWith('https://docs.wcpos.com/error-codes/SYNC121');
});

test('an expanded row without a code shows no help link', async () => {
  render(<LogsScreen {...props} collection={collection} />);
  const id = rows[2].id;
  fireEvent.click(await screen.findByTestId(`logs-chevron-${id}`));
  expect(screen.getByTestId(`logs-detail-${id}`)).not.toBeNull();
  expect(document.querySelector('[data-testid^="logs-help-"]')).toBeNull();
});

const person = { sessionId: 'session-1', registerId: 'register-1', actor: { id: '7', name: 'Ada' } };
const closed: RegisterFact = { ...person, kind: 'session-closed', closureId: 'closure-1', number: 12,
  counted: { cash: 98765 }, variance: { cash: -4321 } };
// Records the fact with the library's own logger into the log store and gives back the stored row. The clock stands
// still for the write, so that no digits of a time or a log id can read as a figure.
async function storeFact(fact: RegisterFact): Promise<LogRecord> {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now() + 1000);
  const store = attachLogStore(collection, { loggers: [registerFactsLogger] });
  recordRegisterFact(fact);
  await store.detach();
  clock.mockRestore();
  return (await collection.findOne({ sort: [{ id: 'desc' }] }).exec())!.toJSON();
}
const contextOf = (row: LogRecord) => JSON.parse(row.detail!).context;

test('with the drawer figures hidden, a closed session shows its closure and no figure', async () => {
  const { id } = await storeFact(closed);
  render(<LogsScreen {...props} collection={collection} hideDrawerFigures />);
  fireEvent.click(await screen.findByTestId(`logs-toggle-${id}`));
  const details = screen.getByTestId(`logs-detail-${id}-details`).textContent!;
  expect(details).toContain('register.session-closed');
  expect(details).toContain('closure-1');
  for (const left of ['98765', '4321', 'counted', 'variance']) expect(details).not.toContain(left);
});

test('with the drawer figures hidden, the copy of a closed session has no figure', async () => {
  const { id } = await storeFact(closed);
  const copyText = vi.fn().mockResolvedValue(undefined);
  render(<LogsScreen {...props} collection={collection} copyText={copyText} hideDrawerFigures />);
  fireEvent.click(await screen.findByTestId(`logs-toggle-${id}`));
  fireEvent.click(screen.getByTestId(`logs-copy-event-${id}`));
  await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
  const copied = copyText.mock.calls[0][0];
  expect(copied).toContain('closure-1');
  expect(copied).not.toContain('98765');
  expect(copied).not.toContain('4321');
});

test('without hideDrawerFigures a closed session shows its figures', async () => {
  const { id } = await storeFact(closed);
  render(<LogsScreen {...props} collection={collection} />);
  fireEvent.click(await screen.findByTestId(`logs-toggle-${id}`));
  const details = screen.getByTestId(`logs-detail-${id}-details`).textContent;
  expect(details).toContain('98765');
  expect(details).toContain('4321');
});

test('hiding the drawer figures takes effect on an open row at once, both ways', async () => {
  const { id } = await storeFact(closed);
  const view = render(<LogsScreen {...props} collection={collection} hideDrawerFigures={false} />);
  fireEvent.click(await screen.findByTestId(`logs-toggle-${id}`));
  const details = () => screen.getByTestId(`logs-detail-${id}-details`).textContent;
  expect(details()).toContain('98765');
  view.rerender(<LogsScreen {...props} collection={collection} hideDrawerFigures />);
  expect(details()).toContain('closure-1');
  expect(details()).not.toContain('98765');
  view.rerender(<LogsScreen {...props} collection={collection} hideDrawerFigures={false} />);
  expect(details()).toContain('98765');
});

test('withoutDrawerFigures takes every figure out of an opening, a movement and a count over the limit, and nothing else', async () => {
  const opened = await storeFact({ ...person, kind: 'session-opened', amount: 500, variance: -20 });
  expect(contextOf(opened)).toMatchObject({ amount: 500, variance: -20 });
  const before = { ...opened };
  const shownOpened = withoutDrawerFigures(opened);
  expect(contextOf(shownOpened)).not.toHaveProperty('amount');
  expect(contextOf(shownOpened)).not.toHaveProperty('variance');
  expect(contextOf(shownOpened)).toEqual({ type: 'register.session-opened', sessionId: 'session-1', registerId: 'register-1' });
  expect(opened).toEqual(before);

  const moved = await storeFact({ ...person, kind: 'movement-recorded', movementId: 'movement-1', movementType: 'paid_out', amount: 700 });
  expect(contextOf(moved)).toHaveProperty('amount', 700);
  const shownMoved = withoutDrawerFigures(moved);
  expect(contextOf(shownMoved)).not.toHaveProperty('amount');
  // The rest of the detail stays as stored, in the same order.
  expect(shownMoved).toEqual({ ...moved, detail: moved.detail!.replace(',"amount":700', '') });
  expect(contextOf(shownMoved)).toMatchObject({ type: 'register.movement-recorded', sessionId: 'session-1',
    registerId: 'register-1', movementId: 'movement-1' });

  const over = await storeFact({ ...person, kind: 'variance-over-threshold', variance: 900, threshold: 300 });
  expect(contextOf(over)).toMatchObject({ variance: 900, threshold: 300 });
  const shownOver = withoutDrawerFigures(over);
  expect(contextOf(shownOver)).not.toHaveProperty('variance');
  expect(contextOf(shownOver)).not.toHaveProperty('threshold');
  expect(contextOf(shownOver)).toMatchObject({ type: 'register.variance-over-threshold', sessionId: 'session-1', registerId: 'register-1' });
});

test('withoutDrawerFigures takes the amount out of a voided movement and keeps what it voids', async () => {
  const voided = await storeFact({ ...person, kind: 'movement-voided', movementId: 'movement-2', movementType: 'paid_out', amount: 700, voids: 'movement-1' });
  expect(contextOf(voided)).toHaveProperty('amount', 700);
  expect(contextOf(withoutDrawerFigures(voided))).toEqual({ type: 'register.movement-voided', sessionId: 'session-1', registerId: 'register-1',
    movementId: 'movement-2', movementType: 'paid_out', voids: 'movement-1' });
});

test('withoutDrawerFigures takes the counted money and the variance out of a closed session and keeps its closure', async () => {
  const row = await storeFact(closed);
  expect(contextOf(row)).toMatchObject({ counted: { cash: 98765 }, variance: { cash: -4321 } });
  expect(contextOf(withoutDrawerFigures(row))).toEqual({ type: 'register.session-closed', sessionId: 'session-1', registerId: 'register-1',
    closureId: 'closure-1', number: 12 });
});

test('withoutDrawerFigures gives an entry that is no register entry back as the same object', () => {
  const row = { ...rows[0], detail: JSON.stringify({ context: { type: 'cart.x', amount: 5 } }) };
  expect(withoutDrawerFigures(row)).toBe(row);
});

test('withoutDrawerFigures drops the detail of a cut register entry and keeps any other it cannot parse', async () => {
  const row = await storeFact(closed);
  const cut = withoutDrawerFigures({ ...row, detail: row.detail!.slice(0, row.detail!.indexOf('98765') + 5) });
  expect(cut).not.toHaveProperty('detail');
  expect(cut).toMatchObject({ id: row.id, message: 'Register session closed' });
  for (const detail of ['{"context":{"type":"cart.x","amount":5', '[unserializable]']) {
    const other = { ...rows[0], detail };
    expect(withoutDrawerFigures(other)).toBe(other);
  }
});

// --- The order a row is about, and the reading and failed states (spec 0101k) ---

/** Holds or fails the collection's storage reads from here on; `calls` counts every read asked for, `asked` lists their ids. */
function gateReads(target: RxCollection<any>) {
  const instance = target.storageInstance;
  const query = instance.query.bind(instance);
  let held: (() => void)[] | null = null;
  const gate = {
    error: null as Error | null,
    hold() { held = []; },
    async release() { const waiting = held ?? []; held = null; await act(async () => { waiting.forEach(go => go()); }); },
    calls: () => spy.mock.calls.length,
    asked: () => spy.mock.calls.map(([prepared]) => (prepared.query.selector as { id?: { $in?: string[] } }).id?.$in),
  };
  const spy = vi.spyOn(instance, 'query').mockImplementation(async prepared => {
    if (held) await new Promise<void>(go => held!.push(go));
    if (gate.error) throw gate.error;
    return query(prepared);
  });
  return gate;
}
// Time for a read that nothing holds to answer and be drawn, before a test says that a state still stands.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const phoneWidth = () => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });

const anOrder = (id: string, fields: Partial<PosOrder> = {}): PosOrder => ({
  id, commandId: crypto.randomUUID(), createdAt: '2026-11-10T11:00:00.000Z', updatedAt: '2026-11-10T11:00:00.000Z', syncStatus: 'applied',
  currency: 'USD', pricesIncludeTax: false, lines: [], payments: [], customer: null,
  subtotalMinor: 4500, discountMinor: 0, taxMinor: 0, totalMinor: 4500,
  taxRounding: { granularity: 'per_line_items', mode: 'half_up' }, ...fields,
});
// The store's own total differs, so a name that took it would show.
const numbered = (orderId: string, displayId?: string) => ({ serverRefs: { orderId, totalMinor: 9999, ...(displayId && { displayId }) } });
/** Writes a log row about `recordId` (none: a row without a record) and gives its id. */
async function logAbout(sequence: number, recordId?: string, fields: Partial<LogRecord> = {}): Promise<string> {
  const id = logRecordId(now() + sequence, sequence);
  await act(async () => { await collection.insert({ id, timestamp: now(), level: 'info', scope: 'outbox', message: `Row ${sequence}`,
    ...(recordId && { syncRecord: { collection: 'pos_orders', recordId, outcome: 'ok' } }), ...fields }); });
  return id;
}
const nameOf = (id: string) => screen.queryByTestId(`logs-record-${id}`)?.textContent;
const named = (id: string, text: string) => waitFor(() => expect(nameOf(id)).toBe(text));

test('a row about an order names it by the number the store shows, with its total, after the scope', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77', '1042')));
  const id = await logAbout(10, 'o1');
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: #1042 · $45.00');
  const subline = screen.getByTestId(`logs-record-${id}`).parentElement!;
  expect(subline.textContent).toBe('outbox·Order: #1042 · $45.00');
  expect(subline.contains(screen.getByTestId(`logs-scope-${id}`))).toBe(true);
  expect(classesOf(`logs-record-${id}`)).toEqual(expect.arrayContaining(['text-xs', 'text-muted-foreground/80']));
  expect(classesOf(`logs-record-${id}`)).not.toContain('font-mono');
});

test("an order without a display number is named by the store's order id", async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const id = await logAbout(10, 'o1');
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: #77 · $45.00');
});

test("an order without a number is named by its customer and total, or by its total alone", async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert([anOrder('o1', { customer: { name: 'Ada Byron' } }), anOrder('o2', { customer: { name: '  ' }, totalMinor: 1250 })]);
  const first = await logAbout(10, 'o1');
  const second = await logAbout(11, 'o2');
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(first, 'Order: Ada Byron · $45.00');
  expect(nameOf(second)).toBe('Order: $12.50');
});

test("the total reads in the store's money format, and in the order's own currency when that is another one", async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert([anOrder('o1', numbered('77')), anOrder('o2', { ...numbered('78'), currency: 'JPY', totalMinor: 500 })]);
  const first = await logAbout(10, 'o1');
  const second = await logAbout(11, 'o2');
  render(<StoreMoneyContext.Provider value={{ currency: 'USD', format: { symbol: 'US$', position: 'right_space', decimalSeparator: ',', thousandSeparator: '.', decimals: 2 } }}>
    <LogsScreen {...props} collection={collection} orders={orders} />
  </StoreMoneyContext.Provider>);
  await waitFor(() => expect(nameOf(first)?.replace(/\s/g, ' ')).toBe('Order: #77 · 45,00 US$'));
  expect(nameOf(second)).toBe('Order: #78 · ¥500');
});

test('a row about an order this device does not have says so', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o2', numbered('78')));
  const id = await logAbout(10, 'o1');
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order (not on this device)');
});

test('a row about an order reads Order until the orders are read', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const id = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  gate.hold();
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order');
  await settle();
  expect(gate.calls()).toBe(1);
  expect(nameOf(id)).toBe('Order');
  await gate.release();
  await named(id, 'Order: #77 · $45.00');
});

test('a row about an order reads Order when the orders cannot be read, and while their store is not open', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const id = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  const view = render(<LogsScreen {...props} collection={collection} orders={null} />);
  await named(id, 'Order');
  await settle();
  expect(nameOf(id)).toBe('Order');
  expect(gate.calls()).toBe(0);
  gate.error = new Error('The orders could not be read');
  view.rerender(<LogsScreen {...props} collection={collection} orders={orders} />);
  await waitFor(() => expect(gate.calls()).toBe(1));
  await settle();
  expect(nameOf(id)).toBe('Order');
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
});

test('the name takes the number when the store accepts the order while the screen is open', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', { syncStatus: 'pending' }));
  const id = await logAbout(10, 'o1');
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: $45.00');
  await act(async () => { await (await orders.findOne('o1').exec())!.incrementalPatch({ syncStatus: 'applied', ...numbered('77', '1042') }); });
  await named(id, 'Order: #1042 · $45.00');
});

test('a second order joins while the first keeps its name', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert([anOrder('o1', numbered('77')), anOrder('o2', numbered('78'))]);
  const first = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(first, 'Order: #77 · $45.00');
  gate.hold();
  const second = await logAbout(11, 'o2');
  await named(second, 'Order');
  expect(nameOf(first)).toBe('Order: #77 · $45.00');
  await waitFor(() => expect(gate.calls()).toBe(2));
  await settle();
  expect([nameOf(first), nameOf(second)]).toEqual(['Order: #77 · $45.00', 'Order']);
  await gate.release();
  await named(second, 'Order: #78 · $45.00');
  expect(nameOf(first)).toBe('Order: #77 · $45.00');
});

test('the orders of another store forget every name at once', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const id = await logAbout(10, 'o1');
  const otherDb = await createRxDatabase({ name: `logs_screen_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  try {
    const others = await addPosOrderCollection(otherDb);
    const view = render(<LogsScreen {...props} collection={collection} orders={orders} />);
    await named(id, 'Order: #77 · $45.00');
    const gate = gateReads(others);
    gate.hold();
    view.rerender(<LogsScreen {...props} collection={collection} orders={others} />);
    expect(nameOf(id)).toBe('Order');
    await settle();
    expect(nameOf(id)).toBe('Order');
    await gate.release();
    await named(id, 'Order (not on this device)');
    view.unmount();
  } finally {
    await otherDb.close();
  }
});

test.each(['wide', 'phone'])('guard: a row about another kind of record, or about none, has no name and no dot (%s)', async width => {
  if (width === 'phone') phoneWidth();
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const ids = [await logAbout(10, undefined, { syncRecord: { collection: 'customers', recordId: 'o1', outcome: 'ok' } }), await logAbout(11)];
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await screen.findByTestId(`logs-row-${ids[0]}`);
  await settle();
  expect(screen.queryAllByTestId(/^logs-record-/)).toEqual([]);
  for (const id of ids) {
    expect(within(screen.getByTestId(`logs-row-${id}`)).getByText('outbox')).not.toBeNull();
    expect(within(screen.getByTestId(`logs-row-${id}`)).queryAllByText(/·|Order/)).toEqual([]);
  }
  expect(gate.calls()).toBe(0);
});

test('on a phone the name stands between the scope and the time taken', async () => {
  phoneWidth();
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77', '1042')));
  const id = await logAbout(10, 'o1', { durationMs: 1500 });
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await waitFor(() => expect(screen.getByTestId(`logs-record-sm-${id}`).textContent).toBe('Order: #1042 · $45.00'));
  expect(screen.getByTestId(`logs-subline-sm-${id}`).textContent).toBe('outbox·Order: #1042 · $45.00·1.5 s');
  expect(screen.queryByTestId(`logs-record-${id}`)).toBeNull();
});

test('rows about the same order, and later rows that bring no new order, read the orders once', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const ids = [await logAbout(10, 'o1'), await logAbout(11, 'o1'), await logAbout(12, 'o1')];
  const gate = gateReads(orders);
  const view = render(<LogsScreen {...props} collection={collection} orders={orders} />);
  for (const id of ids) await named(id, 'Order: #77 · $45.00');
  await screen.findByTestId(`logs-row-${await logAbout(13)}`);
  await named(await logAbout(14, 'o1'), 'Order: #77 · $45.00');
  view.rerender(<LogsScreen {...props} collection={collection} orders={orders} />);
  await settle();
  expect(gate.calls()).toBe(1);
});

/** A store change to order `id`; `orders` is read for the document now, so that a gate set later does not touch it. */
async function changeOf(orders: RxCollection<PosOrder>, id: string) {
  const doc = (await orders.findOne(id).exec())!;
  return (fields: Partial<PosOrder>) => act(async () => { await doc.incrementalPatch(fields); });
}
const dropLog = (id: string) => act(async () => { await (await collection.findOne(id).exec())!.remove(); });

test('a name lost to a failed read comes back with the next change to the orders', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const change = await changeOf(orders, 'o1');
  const id = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: #77 · $45.00');
  gate.error = new Error('The orders could not be read');
  await act(async () => { await orders.insert(anOrder('o2')); });
  await named(id, 'Order');
  expect(screen.queryByTestId('error-boundary-fallback')).toBeNull();
  gate.error = null;
  await change(numbered('77', '1042'));
  await named(id, 'Order: #1042 · $45.00');
});

test('a name comes back after two failed reads, and nothing is read between the changes to the orders', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const change = await changeOf(orders, 'o1');
  const id = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: #77 · $45.00');
  gate.error = new Error('The orders could not be read');
  for (const [other, calls] of [['o2', 2], ['o3', 3]] as const) {
    await act(async () => { await orders.insert(anOrder(other)); });
    await named(id, 'Order');
    await settle();
    expect(gate.calls()).toBe(calls);
    expect(nameOf(id)).toBe('Order');
  }
  gate.error = null;
  await change(numbered('77', '1042'));
  await named(id, 'Order: #1042 · $45.00');
  expect(gate.calls()).toBe(4);
});

test('orders that went away and came back show no old total while they are read again', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const change = await changeOf(orders, 'o1');
  const id = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  const view = render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(id, 'Order: #77 · $45.00');
  view.rerender(<LogsScreen {...props} collection={collection} orders={null} />);
  expect(nameOf(id)).toBe('Order');
  await change({ totalMinor: 5000 });
  gate.hold();
  view.rerender(<LogsScreen {...props} collection={collection} orders={orders} />);
  expect(nameOf(id)).toBe('Order');
  await settle();
  expect(nameOf(id)).toBe('Order');
  await gate.release();
  await named(id, 'Order: #77 · $50.00');
});

test('back from the orders of another store a name waits for its own read, and the late answer of the other changes nothing', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const id = await logAbout(10, 'o1');
  const otherDb = await createRxDatabase({ name: `logs_screen_${crypto.randomUUID()}`, multiInstance: false,
    storage: wrappedValidateAjvStorage({ storage: getRxStorageMemory() }) });
  try {
    const others = await addPosOrderCollection(otherDb);
    await others.insert(anOrder('o1', numbered('99')));
    const [gate, otherGate] = [gateReads(orders), gateReads(others)];
    const view = render(<LogsScreen {...props} collection={collection} orders={orders} />);
    await named(id, 'Order: #77 · $45.00');
    otherGate.hold();
    view.rerender(<LogsScreen {...props} collection={collection} orders={others} />);
    await waitFor(() => expect(otherGate.calls()).toBe(1));
    gate.hold();
    view.rerender(<LogsScreen {...props} collection={collection} orders={orders} />);
    expect(nameOf(id)).toBe('Order');
    await settle();
    expect(nameOf(id)).toBe('Order');
    await gate.release();
    await named(id, 'Order: #77 · $45.00');
    await otherGate.release();
    await settle();
    expect(nameOf(id)).toBe('Order: #77 · $45.00');
    view.unmount();
  } finally {
    await otherDb.close();
  }
});

test('an order whose last row left the log is not read, and a later row about it shows no old name', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const change = await changeOf(orders, 'o1');
  const first = await logAbout(10, 'o1');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(first, 'Order: #77 · $45.00');
  await dropLog(first);
  await waitFor(() => expect(nameOf(first)).toBeUndefined());
  await change({ totalMinor: 5000 });
  await settle();
  expect(gate.calls()).toBe(1);
  gate.hold();
  const second = await logAbout(11, 'o1');
  await screen.findByTestId(`logs-record-${second}`);
  expect(nameOf(second)).toBe('Order');
  await settle();
  expect(nameOf(second)).toBe('Order');
  await gate.release();
  await named(second, 'Order: #77 · $50.00');
});

test('an order whose row left the log is not asked for any more, and the other keeps its name meanwhile', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert([anOrder('o1', numbered('77')), anOrder('o2', numbered('78'))]);
  const first = await logAbout(10, 'o1');
  const second = await logAbout(11, 'o2');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(second, 'Order: #78 · $45.00');
  gate.hold();
  await dropLog(first);
  await waitFor(() => expect(gate.calls()).toBe(2));
  expect(gate.asked()[1]).toEqual(['o2']);
  await settle();
  expect([nameOf(first), nameOf(second)]).toEqual([undefined, 'Order: #78 · $45.00']);
  await gate.release();
  await settle();
  expect(nameOf(second)).toBe('Order: #78 · $45.00');
});

test('an order that left the log while another stayed shows no old name when it comes back before the next read', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert([anOrder('o1', numbered('77')), anOrder('o2', numbered('78'))]);
  const change = await changeOf(orders, 'o1');
  const first = await logAbout(10, 'o1');
  const stays = await logAbout(11, 'o2');
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(first, 'Order: #77 · $45.00');
  expect(nameOf(stays)).toBe('Order: #78 · $45.00');
  gate.hold();
  await dropLog(first);
  await waitFor(() => expect(nameOf(first)).toBeUndefined());
  expect(nameOf(stays)).toBe('Order: #78 · $45.00');
  await change({ totalMinor: 5000 });
  expect(nameOf(stays)).toBe('Order: #78 · $45.00');
  const second = await logAbout(12, 'o1');
  await screen.findByTestId(`logs-record-${second}`);
  expect([nameOf(second), nameOf(stays)]).toEqual(['Order', 'Order: #78 · $45.00']);
  await settle();
  expect([nameOf(second), nameOf(stays)]).toEqual(['Order', 'Order: #78 · $45.00']);
  await gate.release();
  await named(second, 'Order: #77 · $50.00');
  expect(nameOf(stays)).toBe('Order: #78 · $45.00');
});

test('guard: two orders swapped for two others in one render show no old name when they come back', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.bulkInsert(['o1', 'o2', 'o3', 'o4'].map((id, at) => anOrder(id, numbered(`${77 + at}`))));
  const change = await changeOf(orders, 'o1');
  const before = [await logAbout(10, 'o1'), await logAbout(11, 'o2')];
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  await named(before[0], 'Order: #77 · $45.00');
  expect(nameOf(before[1])).toBe('Order: #78 · $45.00');
  gate.hold();
  // The outer act draws only once the log has settled, so the four writes are one render.
  const swap = async (from: string[], sequence: number, to: string[]) => {
    const ids: string[] = [];
    await act(async () => {
      for (const [at, id] of to.entries()) ids.push(await logAbout(sequence + at, id));
      for (const id of from) await dropLog(id);
      await settle();
    });
    return ids;
  };
  const others = await swap(before, 12, ['o3', 'o4']);
  expect(gate.asked()).toEqual([['o2', 'o1'], ['o4', 'o3']]);
  expect(others.map(nameOf)).toEqual(['Order', 'Order']);
  await change({ totalMinor: 5000 });
  const back = await swap(others, 14, ['o1', 'o2']);
  expect(back.map(nameOf)).toEqual(['Order', 'Order']);
  await settle();
  expect(back.map(nameOf)).toEqual(['Order', 'Order']);
  await gate.release();
  await named(back[0], 'Order: #77 · $50.00');
});

test('guard: three rows about one order ask for it once', async () => {
  const orders = await addPosOrderCollection(db);
  await orders.insert(anOrder('o1', numbered('77')));
  const ids = [await logAbout(10, 'o1'), await logAbout(11, 'o1'), await logAbout(12, 'o1')];
  const gate = gateReads(orders);
  render(<LogsScreen {...props} collection={collection} orders={orders} />);
  for (const id of ids) await named(id, 'Order: #77 · $45.00');
  expect(gate.asked()).toEqual([['o1']]);
});

/** What stands in the list's place, and how many rows. */
const place = () => ({ loading: !!screen.queryByTestId('logs-loading'), empty: !!screen.queryByTestId('logs-empty'),
  failed: screen.queryByTestId('error-boundary-fallback-message')?.textContent, rows: shownRows().length });
const LOADING = { loading: true, empty: false, failed: undefined, rows: 0 };
const FAILED = { loading: false, empty: false, failed: 'The log could not be read', rows: 0 };
const listed = (count: number) => ({ loading: false, empty: count === 0, failed: undefined, rows: count });
const readAgain = () => fireEvent.click(screen.getByTestId('error-boundary-fallback-dismiss'));

test('a loader stands in for the list until the log is read, and only then does an empty log say so', async () => {
  await collection.find().remove();
  const gate = gateReads(collection);
  gate.hold();
  render(<LogsScreen {...props} collection={collection} />);
  expect(place()).toEqual(LOADING);
  await settle();
  expect(gate.calls()).toBe(1);
  expect(place()).toEqual(LOADING);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 0 of 0');
  expect(screen.getByTestId('logs-stat-events-value').textContent).toBe('0');
  expect(screen.getByTestId('logs-heading-event')).not.toBeNull();
  await gate.release();
  await waitFor(() => expect(place()).toEqual(listed(0)));
});

test('a log that cannot be read shows the error, not an empty log', async () => {
  const gate = gateReads(collection);
  gate.error = new Error(FAILED.failed);
  render(<LogsScreen {...props} collection={collection} />);
  await waitFor(() => expect(place()).toEqual(FAILED));
  await settle();
  expect(place()).toEqual(FAILED);
  expect(screen.getByTestId('logs-footer').textContent).toBe('Showing 0 of 0');
});

test('dismissing the error reads the log again, as often as it fails', async () => {
  const gate = gateReads(collection);
  gate.error = new Error(FAILED.failed);
  render(<LogsScreen {...props} collection={collection} />);
  await waitFor(() => expect(place()).toEqual(FAILED));
  gate.hold();
  readAgain();
  expect(place()).toEqual(LOADING);
  await settle();
  expect(gate.calls()).toBe(2);
  expect(place()).toEqual(LOADING);
  await gate.release();
  await waitFor(() => expect(place()).toEqual(FAILED));
  gate.error = null;
  readAgain();
  await waitFor(() => expect(place()).toEqual(listed(3)));
  expect(gate.calls()).toBe(3);
  // The list still follows the log.
  await logAbout(10);
  await waitFor(() => expect(place()).toEqual(listed(4)));
});

test('a log that cannot be read any more after a retry shows the error in place of its rows', async () => {
  const gate = gateReads(collection);
  gate.error = new Error(FAILED.failed);
  render(<LogsScreen {...props} collection={collection} />);
  await waitFor(() => expect(place()).toEqual(FAILED));
  gate.error = null;
  readAgain();
  await waitFor(() => expect(place()).toEqual(listed(3)));
  gate.error = new Error(FAILED.failed);
  await logAbout(10);
  await waitFor(() => expect(place()).toEqual(FAILED));
  // Guard: the later failure can be retried too.
  gate.error = null;
  readAgain();
  await waitFor(() => expect(place()).toEqual(listed(4)));
});

test.each(['rows', 'a failure'])('another log starts over with the loader after %s of the former one', async former => {
  const { others } = await db.addCollections<{ others: LogCollection }>({
    others: { schema: logRecordSchema, migrationStrategies: logRecordMigrationStrategies } });
  await others.insert({ id: logRecordId(now(), 20), timestamp: now(), level: 'info', scope: 'sale', message: 'Other log' });
  if (former === 'a failure') gateReads(collection).error = new Error(FAILED.failed);
  const gate = gateReads(others);
  gate.hold();
  const view = render(<LogsScreen {...props} collection={collection} />);
  await waitFor(() => expect(place()).toEqual(former === 'rows' ? listed(3) : FAILED));
  view.rerender(<LogsScreen {...props} collection={others} />);
  expect(place()).toEqual(LOADING);
  await settle();
  expect(place()).toEqual(LOADING);
  await gate.release();
  await waitFor(() => expect(place()).toEqual(listed(1)));
  expect(screen.getByText('Other log')).not.toBeNull();
});
