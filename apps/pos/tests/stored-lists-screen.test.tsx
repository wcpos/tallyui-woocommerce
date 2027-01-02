// The stored rows are real (RxDB's memory storage); only a delay or a failure is faked.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PortalHost } from '@tallyui/primitives';
import { Platform } from 'react-native';
import { createRxDatabase, type RxDatabase } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StoredListsScreen } from '../components/stored-lists-screen';
import { emptyUnopened, readUnopened } from '../lib/catalogue/unopened-list';
import { syncLogger } from '../lib/logs/log-store';
import { formatPrintedAt } from '../lib/receipts/use-receipt-printed-at';
import { setBeforeLeave } from '../lib/sale/before-leave';
import { dismissToast, getToasts } from '../lib/toast/toast';
import { memoryStorage } from './memory-storage';

const mocks = vi.hoisted(() => ({ noDocument: false }));
vi.mock('../lib/catalogue/unopened-list', async importOriginal => {
  const real = await importOriginal<typeof import('../lib/catalogue/unopened-list')>();
  return { ...real, readUnopened: vi.fn(real.readUnopened), emptyUnopened: vi.fn(real.emptyUnopened) };
});
vi.mock('../lib/save-text-file', async importOriginal => {
  const real = await importOriginal<typeof import('../lib/save-text-file')>();
  return { saveTextFile: (name: string, text: string) => {
    const kept = globalThis.document;
    // Only while the function looks: React needs the document to draw the answer.
    if (mocks.noDocument) Object.assign(globalThis, { document: undefined });
    try { return real.saveTextFile(name, text); } finally { if (mocks.noDocument) Object.assign(globalThis, { document: kept }); }
  } };
});

const FLAG = 'tallywoo.parked-missed.till';
const AT = '2026-12-24T10:30:00.000Z';
const ADA = { id: 'p1', parkedAt: AT, lines: [{ name: 'Espresso', quantity: 2 }, { name: 'Scone', quantity: 1 }], totalMinor: 1250, currency: 'USD',
  customer: { id: '7', name: 'Ada' }, note: 'Window table' };
const GUEST = { id: 'p2', parkedAt: AT, lines: [{ name: 'Tea', quantity: 1 }], totalMinor: 300, currency: 'USD' };
const email = (id: string, status: string, over = {}) => ({ id, email: `${id}@example.com`, status, queuedAt: AT, ...over });
const reload = vi.fn();
const flushLogs = vi.fn(async () => {});
const warn = vi.spyOn(syncLogger, 'warn').mockImplementation(() => {});
const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
let db: RxDatabase;
/** What was written into a file that was then closed. */
let files: { name: string; text: string }[];

beforeEach(async () => {
  files = [];
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('location', { ...window.location, reload });
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:list'); static revokeObjectURL = vi.fn(); });
  pick();
  db = await createRxDatabase({ name: `stored_lists_${crypto.randomUUID()}`, multiInstance: false, storage: getRxStorageMemory() });
});
afterEach(async () => {
  cleanup();
  setBeforeLeave(null);
  act(() => dismissToast());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mocks.noDocument = false;
  Platform.OS = 'web';
  await db.close();
});

/** The browser's file picker; `before` runs in front of its step. */
function pick(before: (step: 'pick' | 'write' | 'close') => unknown = () => {}) {
  vi.stubGlobal('showSaveFilePicker', async ({ suggestedName }: { suggestedName: string }) => {
    await before('pick');
    let text = '';
    return { createWritable: async () => ({
      write: async (part: string) => { await before('write'); text += part; },
      close: async () => { await before('close'); files.push({ name: suggestedName, text }); },
    }) };
  });
}
/** Stores the rows of the lists that are given, closes the lists again and draws the page. */
async function draw(lists: { parked?: object[]; emails?: object[] }) {
  for (const [name, rows] of [['parked_carts', lists.parked], ['receipt_emails', lists.emails]] as const) {
    if (!rows) continue;
    const added = await db.addCollections({ [name]: { schema: {
      version: 0, primaryKey: 'id', type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 80 } } } } });
    await added[name].bulkInsert(rows as never[]);
    await added[name].close();
  }
  const catalogue = { db, store: { currency: 'USD' }, flushLogs,
    missing: { parkedCarts: !!lists.parked, receiptEmails: !!lists.emails, settings: [] } } as never;
  render(<><StoredListsScreen catalogue={catalogue} databaseName="till" /><PortalHost /></>);
  for (const kind of ['parked', 'emails'] as const) if (lists[kind]) await waitFor(() => expect(has(`stored-${kind}-loading`)).toBe(false));
}
const get = (id: string) => screen.getByTestId(id);
const has = (id: string) => screen.queryByTestId(id) !== null;
const off = (id: string) => get(id).hasAttribute('disabled') || get(id).getAttribute('aria-disabled') === 'true';
const press = (id: string) => act(async () => { fireEvent.click(get(id)); });
const entry = (id: string) => Array.from(get(id).children, child => child.textContent);
/** Saves the list through the picker and opens the question. */
async function ask(kind: string) {
  await press(`stored-${kind}-save`);
  await waitFor(() => expect(off(`stored-${kind}-empty`)).toBe(false));
  await press(`stored-${kind}-empty`);
}
async function startEmpty(kind: string) { await ask(kind); await press(`stored-${kind}-confirm`); }

test('S-1: both lists are shown with what their rows hold', async () => {
  await draw({ parked: [ADA, GUEST], emails: [email('o1', 'queued', { storeOrderId: '118' }), email('o2', 'failed'), email('o3', 'sent')] });
  expect(get('screen-stored-lists').textContent).toContain('What is stored on this device');
  expect([get('stored-parked-count').textContent, get('stored-emails-count').textContent]).toEqual(['2 parked sales', '3 receipt emails']);
  const at = formatPrintedAt(new Date(AT));
  expect(entry('stored-parked-row-p1')).toEqual(['Ada', at, '2 × Espresso', '1 × Scone', '$12.50', 'Note: Window table']);
  expect(entry('stored-parked-row-p2')).toEqual(['Guest', at, '1 × Tea', '$3.00']);
  expect(['o1', 'o2', 'o3'].map(id => entry(`stored-emails-row-${id}`))).toEqual([
    ['o1@example.com', '#118', 'waiting'], ['o2@example.com', 'order o2', 'failed'], ['o3@example.com', 'order o3', 'sent']]);
  expect(get('stored-emails').textContent).toContain('The file holds customer names and email addresses. Keep it where only the shop can read it.');
});

test('S-2: a list that is open has no section and is not read', async () => {
  await draw({ emails: [email('o1', 'queued')] });
  expect([has('stored-parked'), has('stored-emails')]).toEqual([false, true]);
  expect(vi.mocked(readUnopened).mock.calls.map(([, name]) => name)).toEqual(['receipt_emails']);
});

test('S-3: rows that cannot be read can neither be saved nor emptied, only read again', async () => {
  vi.mocked(readUnopened).mockRejectedValueOnce(new Error('Ada is in here'));
  await draw({ parked: [ADA] });
  expect(get('stored-parked-error').textContent).toBe('These rows could not be read. They are still stored on this device.');
  expect([has('stored-parked-save'), has('stored-parked-empty'), document.body.textContent!.includes('Ada')]).toEqual([false, false, false]);
  await press('stored-parked-retry');
  await waitFor(() => expect(entry('stored-parked-row-p1')[0]).toBe('Ada'));
  expect(has('stored-parked-error')).toBe(false);
});

test('S-4: damaged rows are listed, and the file holds their raw values', async () => {
  const parked = [{ id: 'd1', lines: 'gone', customer: 7, totalMinor: 'much' },
    { id: 'd2', parkedAt: AT, lines: [{ quantity: 2 }, null, { name: 'Tea', quantity: 'x' }], totalMinor: 100, currency: 'not one', customer: null }];
  await draw({ parked, emails: [{ id: 'e1', email: 5, status: 9, storeOrderId: 3 }] });
  expect(entry('stored-parked-row-d1')).toEqual(['Guest', 'time not readable', 'no lines readable', 'total not readable']);
  expect(entry('stored-parked-row-d2').slice(2, 5)).toEqual(['2 × Unnamed item', 'Unnamed item', 'Tea']);
  expect(entry('stored-emails-row-e1')).toEqual(['address not readable', 'order e1', 'waiting']);
  await press('stored-parked-save');
  await waitFor(() => expect(files).toHaveLength(1));
  expect(JSON.parse(files[0].text.split('Complete stored data:\n')[1])).toEqual(parked);
});

test('S-5: the empty list is offered only once the file is closed, not after a cancel', async () => {
  pick(() => { throw new DOMException('No', 'AbortError'); });
  await draw({ parked: [ADA] });
  expect([off('stored-parked-empty'), get('stored-parked').textContent!.includes('Save the list first.')]).toEqual([true, true]);
  await press('stored-parked-save');
  await waitFor(() => expect(off('stored-parked-save')).toBe(false));
  expect([off('stored-parked-empty'), has('stored-parked-saved'), has('stored-parked-confirm-saved'), click.mock.calls.length]).toEqual([true, false, false, 0]);
  const go: Record<string, () => void> = {};
  pick(step => new Promise<void>(resolve => { go[step] = resolve; }));
  await press('stored-parked-save');
  for (const step of ['pick', 'write', 'close']) {
    await waitFor(() => expect(go[step]).toBeDefined());
    expect(off('stored-parked-empty')).toBe(true);
    await act(async () => go[step]());
  }
  await waitFor(() => expect(off('stored-parked-empty')).toBe(false));
  expect(get('stored-parked-saved').textContent).toBe('The list is saved.');
});

test.each(['no picker', 'pick', 'write', 'close'])('S-6: a download has to be confirmed by hand: %s', async failing => {
  pick(step => { if (step === failing) throw new Error('Refused'); });
  if (failing === 'no picker') vi.stubGlobal('showSaveFilePicker', undefined);
  await draw({ parked: [ADA] });
  await press('stored-parked-save');
  await waitFor(() => expect(has('stored-parked-confirm-saved')).toBe(true));
  const [blob] = vi.mocked(URL.createObjectURL).mock.calls[0] as [Blob];
  expect([click.mock.calls.length, blob.type, await blob.text()]).toEqual([1, 'text/plain;charset=utf-8', expect.stringContaining('Ada')]);
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^parked-sales-\d{4}-\d\d-\d\d\.txt$/);
  expect([off('stored-parked-empty'), has('stored-parked-saved')]).toEqual([true, false]);
  await press('stored-parked-confirm-saved');
  expect(off('stored-parked-empty')).toBe(false);
  await press('stored-parked-confirm-saved');
  expect(off('stored-parked-empty')).toBe(true);
});

test('S-7: the file holds every entry of the page and every stored value', async () => {
  const emails = [email('o1', 'queued', { storeOrderId: '118' }), email('o2', 'failed')];
  await draw({ parked: [ADA, GUEST], emails });
  for (const [kind, rows] of [['parked', [ADA, GUEST]], ['emails', emails]] as const) {
    const shown = rows.map(row => entry(`stored-${kind}-row-${row.id}`).join('\n  '));
    await press(`stored-${kind}-save`);
    await waitFor(() => expect(has(`stored-${kind}-saved`)).toBe(true));
    const { name, text } = files.pop()!;
    const [readable, data] = text.split('\n\nComplete stored data:\n');
    expect(readable.split('\n\n')).toEqual([`2 ${kind === 'parked' ? 'parked sales' : 'receipt emails'} stored on this device`, ...shown]);
    expect(JSON.parse(data)).toEqual(rows);
    expect(name).toMatch(kind === 'parked' ? /^parked-sales-\d{4}-\d\d-\d\d\.txt$/ : /^receipt-emails-\d{4}-\d\d-\d\d\.txt$/);
  }
});

const GOOD = 'from this device for good.';
test.each<['parked' | 'emails', string[], string]>([
  ['parked', [''], `1 parked sale will be deleted ${GOOD} After that it is only in the file you saved.`],
  ['parked', ['', ''], `2 parked sales will be deleted ${GOOD} After that they are only in the file you saved.`],
  ['emails', ['sent'], `1 receipt email will be deleted ${GOOD} After that it is only in the file you saved.`],
  ['emails', ['queued'], `1 receipt email will be deleted ${GOOD} It was not sent yet and will not be sent. After that it is only in the file you saved.`],
  ['emails', ['sent', 'sent'], `2 receipt emails will be deleted ${GOOD} After that they are only in the file you saved.`],
  ['emails', ['sent', 'queued', 'failed'], `3 receipt emails will be deleted ${GOOD} 2 of them were not sent yet and will not be sent. After that they are only in the file you saved.`],
])('S-8: the question names the count, and Cancel deletes nothing: %s %j', async (kind, states, text) => {
  await draw({ [kind]: states.map((status, i) => kind === 'parked' ? { ...GUEST, id: `p${i}` } : email(`o${i}`, status)) });
  await ask(kind);
  expect(get(`stored-${kind}-question`).textContent).toContain(`Start with an empty list?${text}`);
  await press(`stored-${kind}-cancel`);
  expect(has(`stored-${kind}-question`)).toBe(false);
  expect([vi.mocked(emptyUnopened).mock.calls.length, reload.mock.calls.length]).toEqual([0, 0]);
});

test.each(['parked', 'emails'] as const)('S-9: confirmed, the list is emptied, logged and the app loaded again: %s', async kind => {
  localStorage.setItem(FLAG, '1');
  const order: string[] = [];
  warn.mockImplementationOnce(() => { order.push('warned'); });
  flushLogs.mockImplementationOnce(async () => { await new Promise(resolve => setTimeout(resolve, 5)); order.push('flushed'); });
  reload.mockImplementationOnce(() => { order.push(`reloaded, mark ${localStorage.getItem(FLAG)}`); });
  await draw({ parked: [ADA, GUEST], emails: [email('o1', 'queued'), email('o2', 'sent')] });
  await startEmpty(kind);
  await waitFor(() => expect(order).toEqual(['warned', 'flushed', `reloaded, mark ${kind === 'parked' ? null : 1}`]));
  const [list, other] = kind === 'parked' ? ['parked_carts', 'receipt_emails'] : ['receipt_emails', 'parked_carts'];
  expect(warn.mock.calls).toEqual([['A list that could not be opened was emptied', { list, count: 2 }]]);
  expect([(await readUnopened(db, list)).length, (await readUnopened(db, other)).length]).toEqual([0, 2]);
  expect([reload.mock.calls.length, off(`stored-${kind}-empty`)]).toEqual([1, true]);
});

test('S-10: an open sale that cannot be left keeps the list', async () => {
  setBeforeLeave(async () => 'Finish or cancel the payment first.');
  await draw({ parked: [ADA] });
  await startEmpty('parked');
  await waitFor(() => expect(getToasts().map(({ title }) => title)).toEqual(['Finish or cancel the payment first.']));
  expect([vi.mocked(emptyUnopened).mock.calls.length, warn.mock.calls.length, reload.mock.calls.length, off('stored-parked-empty')]).toEqual([0, 0, 0, false]);
});

test('S-11: rows that changed since are shown and have to be saved again', async () => {
  vi.mocked(readUnopened).mockResolvedValueOnce([{ ...ADA, totalMinor: 1 }]);
  await draw({ parked: [ADA] });
  await startEmpty('parked');
  await waitFor(() => expect(entry('stored-parked-row-p1')).toContain('$12.50'));
  expect(get('stored-parked-message').textContent).toBe('The stored rows have changed. Look at them again.');
  expect([off('stored-parked-empty'), has('stored-parked-saved'), warn.mock.calls.length, reload.mock.calls.length]).toEqual([true, false, 0, 0]);
  await startEmpty('parked');
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

test('S-12: a list that could not be emptied is read again, without the reason on the page', async () => {
  vi.mocked(emptyUnopened).mockRejectedValueOnce(new Error('Secret row'));
  await draw({ parked: [ADA] });
  await startEmpty('parked');
  await waitFor(() => expect([vi.mocked(readUnopened).mock.calls.length, has('stored-parked-row-p1')]).toEqual([2, true]));
  expect(get('stored-parked-message').textContent).toBe('The list could not be emptied completely. Look at what is still stored.');
  expect(document.body.textContent).not.toContain('Secret');
  expect([off('stored-parked-empty'), has('stored-parked-saved'), warn.mock.calls.length, reload.mock.calls.length, getToasts()]).toEqual([true, false, 0, 0, []]);
});

test('S-13: two quick presses empty once, and meanwhile the section is off', async () => {
  let end!: (done: boolean) => void;
  vi.mocked(emptyUnopened).mockReturnValueOnce(new Promise(resolve => { end = resolve; }));
  await draw({ parked: [ADA] });
  await ask('parked');
  const confirm = get('stored-parked-confirm');
  await act(async () => { confirm.click(); confirm.click(); });
  expect([off('stored-parked-save'), off('stored-parked-empty')]).toEqual([true, true]);
  await act(async () => end(true));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect([vi.mocked(emptyUnopened).mock.calls.length, warn.mock.calls.length]).toEqual([1, 1]);
});

test('S-14: a build that cannot save a file cannot empty the list', async () => {
  Platform.OS = 'ios';
  mocks.noDocument = true;
  await draw({ parked: [ADA] });
  await press('stored-parked-save');
  await waitFor(() => expect(get('stored-parked-unavailable').textContent).toBe("This build can't save a file, so the list can't be emptied here."));
  expect([off('stored-parked-empty'), files, click.mock.calls.length]).toEqual([true, [], 0]);
});

test('S-14b: a build that cannot load itself again says that the list is empty and offers nothing more', async () => {
  await draw({ parked: [ADA] });
  Platform.OS = 'ios';
  await startEmpty('parked');
  await waitFor(() => expect(get('stored-parked-emptied').textContent).toBe('The list is empty. Close the app completely and open it again.'));
  expect([has('stored-parked-save'), has('stored-parked-empty'), reload.mock.calls.length]).toEqual([false, false, 0]);
});

test('S-15: a log that cannot be written does not stop the reload', async () => {
  flushLogs.mockRejectedValueOnce(new Error('No disk'));
  await draw({ parked: [ADA] });
  await startEmpty('parked');
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});
