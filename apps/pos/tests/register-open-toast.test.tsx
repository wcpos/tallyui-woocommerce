import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { Pressable, Text } from 'react-native';
import { RegisterMovementStrandedError, RegisterSessionClosedError, RegisterSessionRequiredError } from '@tallyui/pos';
import { RegisterControls } from '../components/register-controls';
import { dismissToast, getToasts } from '../lib/toast/toast';

// v2 open-register-card.tsx:62-70: after `actions.openSession(...)` resolves, a success toast titled
// register.register_open_toast (core.json "✓ Register open · float {amount}"). A reload shows nothing.

// Hoisted: the components mock below reads them.
const { AMOUNTS, recorded, refused } = vi.hoisted(() => ({
  AMOUNTS: { paid_in: 2000, paid_out: 550, no_sale: 0 }, recorded: vi.fn(), refused: vi.fn(),
}));
let current: Record<string, unknown> = {};
vi.mock('../lib/register/register-context', () => ({ useRegister: () => current }));

vi.mock('@tallyui/components', async importOriginal => ({
  ...await importOriginal<typeof import('@tallyui/components')>(),
  // Stands in for TallyUI's OpenRegisterCard, which calls the `register` prop's openSession.
  RegisterColumn: ({ register, children }: { register: { actions: { openSession(input: object): Promise<unknown> } }; children: import('react').ReactNode }) => <>
    <Pressable testID="stub-open" onPress={() => {
      register.actions.openSession({ expectedFloatMinor: 10000, countedFloatMinor: 15000 }).catch(() => {});
    }}><Text>Open</Text></Pressable>
    {children}
  </>,
  // Stands in for TallyUI's MovementSheet, which calls the panel's `register` prop's recordMovement.
  RegisterPanel: ({ register }: { register: { actions: { recordMovement(input: object): Promise<unknown> } } }) => <>
    {Object.entries(AMOUNTS).map(([type, amountMinor]) => <Pressable key={type} testID={`stub-${type}`} onPress={() => {
      register.actions.recordMovement({ type, amountMinor, reason: 'Milk' }).then(recorded, refused);
    }}><Text>{type}</Text></Pressable>)}
  </>,
  RegisterCount: () => null,
}));

afterEach(() => { cleanup(); dismissToast(); vi.restoreAllMocks(); });

const openSession = vi.fn<(input: object) => Promise<unknown>>();
const snapshot = (enabled: boolean, session: { status: string; counted_float_minor: number } | null) =>
  ({ enabled, session, lastClosure: undefined, actions: { openSession } });
const OPEN = { status: 'open', counted_float_minor: 15000 };

function mount(first: Record<string, unknown>) {
  current = first;
  const ui = () => <RegisterControls currency="USD" locale="en-US" storeName="Store" cartEmpty><Text>cart</Text></RegisterControls>;
  const view = render(ui());
  return { next(snap: Record<string, unknown>) { current = snap; view.rerender(ui()); } };
}

test('closed, then the cashier opens with a counted float of 150.00: one success toast with the float', async () => {
  openSession.mockReset().mockResolvedValue({ id: 's1' });
  const app = mount(snapshot(true, null));
  await act(async () => { fireEvent.click(screen.getByTestId('stub-open')); });
  app.next(snapshot(true, OPEN));
  expect(openSession).toHaveBeenCalledTimes(1);
  expect(openSession).toHaveBeenCalledWith({ expectedFloatMinor: 10000, countedFloatMinor: 15000 });
  expect(getToasts()).toEqual([expect.objectContaining({ title: '✓ Register open · float $150.00', type: 'success' })]);
});

test('a mount with a session already open shows no toast, nor after a re-render', () => {
  const app = mount(snapshot(true, OPEN));
  expect(getToasts()).toEqual([]);
  app.next(snapshot(true, { ...OPEN }));
  expect(getToasts()).toEqual([]);
});

test('the reload hydration sequence ending open shows no toast', () => {
  // RegisterProvider renders sessions off until the register binds, then no session until the query loads.
  const app = mount(snapshot(false, null));
  app.next(snapshot(true, null));
  app.next(snapshot(true, OPEN));
  expect(getToasts()).toEqual([]);
});

test('open, then counting, then closed shows no open toast', () => {
  const app = mount(snapshot(true, OPEN));
  app.next(snapshot(true, { ...OPEN, status: 'counting' }));
  app.next(snapshot(true, null));
  expect(getToasts()).toEqual([]);
});

test('a refused open shows no toast', async () => {
  openSession.mockReset().mockRejectedValue(new Error('refused'));
  mount(snapshot(true, null));
  await act(async () => { fireEvent.click(screen.getByTestId('stub-open')); });
  expect(openSession).toHaveBeenCalledTimes(1);
  expect(getToasts()).toEqual([]);
});

const recordMovement = vi.fn<(input: object) => Promise<{ id: string }>>();
const voidMovement = vi.fn<(id: string) => Promise<unknown>>();
function mountOpen(blind = false) {
  for (const mock of [recorded, refused, recordMovement, voidMovement]) mock.mockReset();
  mount({ ...snapshot(true, OPEN), blind, actions: { openSession, recordMovement, voidMovement } });
}
const press = (type: string) => act(async () => { fireEvent.click(screen.getByTestId(`stub-${type}`)); });

test.each([
  ['paid_in', 'Paid in $20.00'],
  ['paid_out', 'Paid out $5.50'],
  ['no_sale', 'No sale'],
] as const)('a recorded %s: one success toast "%s" with Undo, and the sheet gets the row back', async (type, title) => {
  mountOpen();
  const row = { id: 'm1' };
  recordMovement.mockResolvedValue(row);
  await press(type);
  expect(recordMovement.mock.calls).toEqual([[{ type, amountMinor: AMOUNTS[type], reason: 'Milk' }]]);
  expect(getToasts()).toEqual([expect.objectContaining({ title, type: 'success', action: expect.objectContaining({ label: 'Undo' }) })]);
  expect(recorded.mock.calls[0][0]).toBe(row);
});

test('a blind cashier: the movement toast names no amount', async () => {
  mountOpen(true);
  recordMovement.mockResolvedValue({ id: 'm1' });
  await press('paid_in');
  expect(getToasts().map(item => item.title)).toEqual(['Paid in']);
});

test('no movement toast before the write resolves, and none after a refused write, whose error reaches the sheet', async () => {
  mountOpen();
  let write!: (row: { id: string }) => void;
  recordMovement.mockReturnValueOnce(new Promise(resolve => { write = resolve; }));
  await press('paid_in');
  expect(recordMovement).toHaveBeenCalledTimes(1);
  expect(getToasts()).toEqual([]);
  await act(async () => { write({ id: 'm1' }); });
  expect(getToasts()).toHaveLength(1);
  dismissToast();
  const error = new Error('refused');
  recordMovement.mockRejectedValueOnce(error);
  await press('paid_in');
  expect(refused.mock.calls[0][0]).toBe(error);
  expect(getToasts()).toEqual([]);
});

test("Undo on the first of two movements' toasts takes back the first one, once, and says nothing", async () => {
  mountOpen();
  recordMovement.mockResolvedValueOnce({ id: 'm1' }).mockResolvedValueOnce({ id: 'm2' });
  voidMovement.mockResolvedValue({ id: 'v1' });
  await press('paid_in');
  await press('paid_out');
  await act(async () => { getToasts().find(item => item.title === 'Paid in $20.00')!.action!.onPress(); });
  expect(voidMovement.mock.calls).toEqual([['m1']]);
  expect(getToasts().filter(item => item.type === 'error')).toEqual([]);
});

const NOT_OPEN = 'The register is being counted or is closed. During a count, press Back to selling, then undo it in the register panel.';
test.each([
  ['paid_in', 'Paid in was not undone.', new RegisterSessionRequiredError(), NOT_OPEN],
  ['paid_out', 'Paid out was not undone.', new RegisterSessionClosedError(), NOT_OPEN],
  ['no_sale', 'No sale was not undone.', new Error('The disk is full.'), 'The disk is full.'],
])('a refused Undo of %s: "%s" and why (%s)', async (type, title, error, description) => {
  mountOpen();
  recordMovement.mockResolvedValue({ id: 'm1' });
  voidMovement.mockRejectedValue(error);
  await press(type);
  const { onPress } = getToasts()[0].action!;
  dismissToast();
  await act(async () => { onPress(); });
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'error', title, description })]);
});

test("an Undo written as the session closed: one warning that it was undone, and the error's own message", async () => {
  mountOpen();
  recordMovement.mockResolvedValue({ id: 'm1' });
  const error = new RegisterMovementStrandedError({ id: 'v1', session_id: 's1' });
  voidMovement.mockRejectedValue(error);
  await press('paid_in');
  const { onPress } = getToasts()[0].action!;
  dismissToast();
  await act(async () => { onPress(); });
  expect(getToasts()).toEqual([expect.objectContaining({ type: 'warning', title: 'Paid in was undone.', description: error.message })]);
});
