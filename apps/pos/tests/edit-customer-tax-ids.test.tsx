// The Edit customer dialog shows and saves tax IDs, drawn as in Add customer (PARITY 170). Rows 1 to 30 and 32 to 35 are the specs'; row 31 is in customers-screen.test.tsx.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConnectorUnauthorizedError, CustomerServiceError, CustomerTaxIdsChangedError, type Customer, type CustomerPatch, type CustomerTaxId } from '@tallyui/core';
import { PortalHost } from '@tallyui/primitives';
import { EditCustomerDialog } from '../components/edit-customer-dialog';
import { Toaster } from '../components/toaster';
import { OnlineStatusContext, type OnlineStatus } from '../lib/online/online-status';
import { dismissToast } from '../lib/toast/toast';

const VAT = { type: 'eu_vat', value: 'DE123456789', country: 'DE' };
const PIVA = { type: 'it_piva', value: '12345678901', country: 'IT' };
const NEW_VAT = { ...VAT, value: 'DE999999999' };
const X = { ...VAT, value: 'DE111111111' };
const Y = { ...VAT, value: 'DE222222222' };
const bare: Customer = { id: '7', name: 'Hal Holder', firstName: 'Hal', lastName: 'Holder', email: 'hal@example.invalid', phone: '123' };
const holder: Customer = { ...bare, taxIds: [VAT], unlistedTaxIds: [PIVA] };

const update = vi.fn<(id: string, patch: CustomerPatch) => Promise<Customer>>();
const get = vi.fn<(id: string) => Promise<Customer | null>>();
const onClose = vi.fn();
const onSaved = vi.fn();
beforeEach(() => {
  // A store that keeps what it is sent.
  update.mockReset().mockImplementation(async (_, { seenTaxIds, ...patch }) => ({ ...(seenTaxIds ? bare : holder), ...patch }));
  get.mockReset().mockResolvedValue(holder);
  onClose.mockReset();
  onSaved.mockReset();
});
afterEach(() => { act(() => dismissToast()); cleanup(); });

/** The dialog in a parent that takes it away on close, as the Customers screen does. */
function Parent({ customer, read }: { customer: Customer; read?: typeof get }) {
  const [open, setOpen] = useState(true);
  return open ? <EditCustomerDialog customer={customer} get={read} update={update} defaultCountry="DE" onSaved={onSaved}
    onClose={() => { onClose(); setOpen(false); }} /> : null;
}
const tree = (customer = holder, status: OnlineStatus = 'online-website-available', read?: typeof get) => (
  <OnlineStatusContext.Provider value={{ status }}><Parent customer={customer} read={read} /><PortalHost /><Toaster /></OnlineStatusContext.Provider>);
const mount = (...args: Parameters<typeof tree>) => render(tree(...args));
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const field = (testID: string) => screen.getByTestId(testID) as HTMLInputElement;
const row = (index: number, part: string) => `customer-tax-ids-${index}-${part}`;
const type = (index: number, value: string) => fireEvent.change(field(row(index, 'value')), { target: { value } });
const input = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLInputElement;
const typeInto = (placeholder: string, value: string) => fireEvent.change(input(placeholder), { target: { value } });
const add = () => press('customer-tax-ids-add');
const save = () => press('customer-editor-save');
const numbers = () => screen.queryAllByLabelText('Tax ID').map(node => (node as HTMLInputElement).value);
const absent = (testID: string) => expect(screen.queryByTestId(testID)).toBeNull();
const noToast = () => { absent('success-toast'); absent('warning-toast'); };
const isDisabled = (testID: string) => screen.getByTestId(testID).getAttribute('aria-disabled') === 'true';
const closed = () => waitFor(() => { expect(onClose).toHaveBeenCalledOnce(); absent('customer-editor-form'); });
/** Nothing had changed: the same customer comes back. */
function closedUnsaved() {
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onSaved.mock.calls[0][0]).toBe(holder);
  expect(onClose).toHaveBeenCalledOnce();
  noToast();
}

test('row 1: every tax ID the store holds is shown, also one another plugin wrote', () => {
  mount();
  const body = within(screen.getByTestId('customer-editor'));
  expect(body.getByText('Tax IDs')).toBeTruthy();
  expect(numbers()).toEqual(['DE123456789', '12345678901']);
  expect([0, 1].map(index => screen.getByTestId(row(index, 'type')).textContent)).toEqual(['EU VAT', 'Italy P. IVA']);
  for (const part of ['warning', 'duplicate']) for (const index of [0, 1]) absent(row(index, part));
  // Save stays in view, under the part that scrolls.
  expect(body.queryByTestId('customer-editor-save')).toBeNull();
});

test('row 2: an edit of the phone alone writes no tax IDs', async () => {
  mount();
  typeInto('Phone number', '456');
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { phone: '456' }]]);
  expect(screen.getByTestId('success-toast').textContent).toContain('Hal Holder saved');
});

test('row 3: a changed number sends the whole list, and nothing but the tax IDs', async () => {
  mount();
  type(0, ' DE999999999 ');
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [NEW_VAT, PIVA], seenTaxIds: [VAT, PIVA] }]]);
});

test('row 4: removing every tax ID sends an empty list', async () => {
  mount();
  press(row(0, 'remove'));
  press(row(0, 'remove'));
  expect(numbers()).toEqual([]);
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [], seenTaxIds: [VAT, PIVA] }]]);
  expect(screen.getByTestId('success-toast')).toBeTruthy();
});

test('row 5: an added empty row is no change', () => {
  mount();
  add();
  expect(numbers()).toHaveLength(3);
  save();
  expect(update).not.toHaveBeenCalled();
  closedUnsaved();
});

test('row 6: a number changed and changed back is no change', () => {
  mount();
  type(0, 'DE999999999');
  type(0, 'DE123456789');
  save();
  expect(update).not.toHaveBeenCalled();
  closedUnsaved();
});

test('row 7: the phone and the tax IDs go in one save', async () => {
  mount();
  type(0, 'DE999999999');
  typeInto('Phone number', '456');
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { phone: '456', taxIds: [NEW_VAT, PIVA], seenTaxIds: [VAT, PIVA] }]]);
});

/** Adds Y, removes the first, and is refused by a store that holds X. */
async function refused() {
  update.mockRejectedValueOnce(new CustomerTaxIdsChangedError([X]));
  add();
  type(2, Y.value);
  press(row(0, 'remove'));
  save();
  expect((await screen.findByTestId('customer-editor-error')).textContent).toBe("The store's tax IDs for this customer have changed. "
    + 'They are shown now, with the ones you added. Nothing was saved: check them, then save again.');
  expect(numbers()).toEqual([X.value, Y.value]);
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  noToast();
}

test('row 8: a store that holds others shows them with the added one, and the next save has seen them', async () => {
  mount();
  typeInto('Phone number', '456');
  await refused();
  expect(input('Phone number').value).toBe('456');
  save();
  await closed();
  expect(update.mock.calls[1]).toStrictEqual(['7', { phone: '456', taxIds: [X, Y], seenTaxIds: [X] }]);
});

test("row 9: after a refusal the store's own list is no change", async () => {
  mount();
  await refused();
  press(row(1, 'remove'));
  absent('customer-editor-error');
  save();
  expect(update).toHaveBeenCalledOnce();
  closedUnsaved();
});

test.each<[string, Partial<Customer>, string?]>([
  ['without the new one', { taxIds: [PIVA] }],
  ['with one that was not sent', { taxIds: [NEW_VAT, PIVA], unlistedTaxIds: [X] }],
  ['with one of them twice', { taxIds: [NEW_VAT, PIVA, PIVA] }],
  // The store counts the two spellings as one ID, so its answer is as long as the list sent.
  ['with one that was not sent in place of a second spelling', { taxIds: [NEW_VAT, PIVA, X] }, 'DE 999999999'],
])('row 10: a store that answers %s is reported, and the dialog closes', async (_, answer, spelling) => {
  const saved = { ...bare, ...answer };
  update.mockResolvedValue(saved);
  mount();
  type(0, 'DE999999999');
  if (spelling) { add(); type(2, spelling); }
  save();
  await closed();
  expect(update.mock.calls[0][1].taxIds).toEqual([NEW_VAT, PIVA, ...(spelling ? [{ ...NEW_VAT, value: spelling }] : [])]);
  const toast = within(screen.getByTestId('warning-toast'));
  expect(toast.getByText('Hal Holder saved')).toBeTruthy();
  expect(toast.getByText("The store holds other tax IDs than the ones here. Check them in the store's admin.")).toBeTruthy();
  absent('success-toast');
  expect(onSaved.mock.calls).toEqual([[saved]]);
});

test('row 11: an ID the store answers in unlistedTaxIds was kept', async () => {
  update.mockResolvedValue({ ...bare, taxIds: [PIVA], unlistedTaxIds: [NEW_VAT] });
  mount();
  type(0, 'DE999999999');
  save();
  await closed();
  expect(screen.getByTestId('success-toast')).toBeTruthy();
  absent('warning-toast');
});

test('row 12: a running save locks the rows and Save, and its answer after Cancel does nothing', async () => {
  let answer!: (customer: Customer) => void;
  update.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  mount();
  type(0, 'DE999999999');
  save();
  for (const part of ['value', 'country']) expect(field(row(0, part)).readOnly, part).toBe(true);
  for (const button of [row(0, 'type'), row(0, 'remove'), 'customer-tax-ids-add', 'customer-editor-save']) {
    expect(isDisabled(button), button).toBe(true);
    press(button);
  }
  expect(numbers()).toEqual(['DE999999999', '12345678901']);
  expect(update).toHaveBeenCalledOnce();
  press('customer-editor-cancel');
  await closed();
  await act(async () => { answer({ ...bare, taxIds: [NEW_VAT, PIVA] }); });
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
  noToast();
});

test('row 13: an email that is not valid is not saved, and typing clears the message', () => {
  mount();
  typeInto('email@example.com', 'hal@');
  save();
  expect(screen.getByTestId('customer-editor-form-email-error').textContent).toBe('Invalid email address');
  expect(update).not.toHaveBeenCalled();
  typeInto('email@example.com', 'hal@e');
  absent('customer-editor-form-email-error');
});

test('row 14: Save is disabled offline', () => {
  mount(holder, 'offline');
  typeInto('Phone number', '456');
  expect(isDisabled('customer-editor-save')).toBe(true);
  save();
  expect(update).not.toHaveBeenCalled();
});

test('row 15: a cashier without the right is told so, with everything typed still there', async () => {
  update.mockRejectedValue(new ConnectorUnauthorizedError('Forbidden', 403));
  mount();
  typeInto('Phone number', '456');
  save();
  const error = await screen.findByTestId('customer-editor-error');
  expect(error.textContent).toBe("You don't have permission to save customers. An administrator can grant it in WP Admin > POS > Settings > Access.");
  expect(error.getAttribute('role')).toBe('alert');
  expect(input('Phone number').value).toBe('456');
  expect(onClose).not.toHaveBeenCalled();
  expect(isDisabled('customer-editor-save')).toBe(false);
});

test('row 16: a first tax ID starts with the type and country of the store', async () => {
  mount(bare);
  expect(numbers()).toEqual([]);
  add();
  type(0, 'DE123456789');
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [VAT], seenTaxIds: [] }]]);
});

const CHANGED = "The store's tax IDs for this customer have changed. They are shown now, with the ones you added. Nothing was saved: check them, then save again.";
const NEW_PIVA = { ...PIVA, value: '99999999999' };
const OTHER = { type: 'other', value: '123456789' };
const DK = { type: 'eu_vat', value: '12345678', country: 'DK' };
const FI = { ...DK, country: 'FI' };
const twins: Customer = { ...bare, taxIds: [DK, FI, PIVA] };
const errorText = async () => (await screen.findByTestId('customer-editor-error')).textContent;
/** The dialog with a source that reads: `stored` is what the store holds by the time of the save. */
function mountReading(stored: CustomerTaxId[] = [VAT, PIVA], customer = holder) {
  get.mockResolvedValue({ ...bare, taxIds: stored });
  return mount(customer, undefined, get);
}

test.each([
  ['row 17: an ID with the number of a shown one', [VAT, PIVA, OTHER]],
  ['row 18: another label on a shown one', [{ ...VAT, label: 'Head office' }, PIVA]],
])('%s, added at the store since, is shown before anything is sent', async (_, stored) => {
  mountReading(stored);
  type(1, NEW_PIVA.value);
  save();
  expect(await errorText()).toBe(CHANGED);
  expect(update).not.toHaveBeenCalled();
  expect(numbers()).toEqual([...stored, NEW_PIVA].map(id => id.value));
  expect(onClose).not.toHaveBeenCalled();
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [...stored, NEW_PIVA], seenTaxIds: stored }]]);
});

test('row 19: the same IDs in another order are no change at the store', async () => {
  mountReading([PIVA, VAT]);
  type(1, NEW_PIVA.value);
  save();
  await closed();
  expect(get.mock.calls).toEqual([['7']]);
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [VAT, NEW_PIVA], seenTaxIds: [VAT, PIVA] }]]);
});

test('row 20: a read that fails sends nothing and keeps what was typed', async () => {
  mountReading();
  get.mockRejectedValueOnce(new CustomerServiceError('network', 'offline'));
  type(1, NEW_PIVA.value);
  typeInto('Phone number', '456');
  save();
  expect(await errorText()).toBe("Could not reach the store's customers: offline");
  expect(update).not.toHaveBeenCalled();
  expect(numbers()).toEqual([VAT.value, NEW_PIVA.value]);
  expect(input('Phone number').value).toBe('456');
  save();
  await closed();
  expect(update).toHaveBeenCalledOnce();
});

test('row 21: the read locks the rows and Save, and after Cancel its answer sends nothing', async () => {
  let answer!: (customer: Customer) => void;
  mountReading();
  get.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  type(1, NEW_PIVA.value);
  save();
  expect(field(row(1, 'value')).readOnly).toBe(true);
  for (const button of [row(0, 'remove'), 'customer-editor-save']) expect(isDisabled(button), button).toBe(true);
  press('customer-editor-cancel');
  await closed();
  await act(async () => { answer(holder); });
  expect(get).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  noToast();
});

test('a customer the read does not find is left to the answer of the save', async () => {
  mountReading();
  get.mockResolvedValue(null);
  update.mockRejectedValue(new CustomerServiceError('invalid', 'Unknown customer'));
  type(1, NEW_PIVA.value);
  save();
  expect(await errorText()).toBe('The store refused: Unknown customer');
  expect(get).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledOnce();
});

test.each([['row 22', holder], ['row 24: with a repeat at the store', twins]])('%s: the phone alone is saved without a read', async (_, customer) => {
  mountReading([VAT, PIVA], customer);
  typeInto('Phone number', '456');
  save();
  await closed();
  expect(get).not.toHaveBeenCalled();
  expect(update.mock.calls).toStrictEqual([['7', { phone: '456' }]]);
});

test('row 23: a repeat the store holds is not dropped by another edit: the cashier removes one', async () => {
  mountReading(twins.taxIds, twins);
  type(2, NEW_PIVA.value);
  save();
  expect(await errorText()).toBe('The same tax ID is in the list twice. Remove one of them, then save again.');
  expect(get).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  press(row(1, 'remove'));
  absent('customer-editor-error');
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [DK, NEW_PIVA], seenTaxIds: [DK, FI, PIVA] }]]);
});

test('row 25: removing a repeat the store holds is a change', async () => {
  mountReading(twins.taxIds, twins);
  press(row(1, 'remove'));
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [DK, PIVA], seenTaxIds: [DK, FI, PIVA] }]]);
});

test('row 26: another country is a change', async () => {
  const us = { type: 'other', value: '77', country: 'US' };
  mountReading([us], { ...bare, taxIds: [us] });
  fireEvent.change(field(row(0, 'country')), { target: { value: 'CA' } });
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [{ ...us, country: 'CA' }], seenTaxIds: [us] }]]);
});

test('row 27: Save is disabled without an email', () => {
  mount();
  expect(isDisabled('customer-editor-save')).toBe(false);
  typeInto('email@example.com', '  ');
  expect(isDisabled('customer-editor-save')).toBe(true);
});

test('row 28: Save pressed twice at once reads and writes once', async () => {
  mountReading();
  type(1, NEW_PIVA.value);
  act(() => { save(); save(); });
  await closed();
  expect(get).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledOnce();
});

test.each([
  ['row 29: a store that keeps only the first of two', { ...bare, taxIds: [NEW_VAT] }],
  ['row 30: a store that answers with the customer as it was', holder],
])('%s is reported', async (_, answer) => {
  update.mockResolvedValue(answer);
  mount();
  type(0, NEW_VAT.value);
  save();
  await closed();
  expect(update.mock.calls[0][1].taxIds).toEqual([NEW_VAT, PIVA]);
  expect(screen.getByTestId('warning-toast').textContent).toContain('The store holds other tax IDs than the ones here.');
  absent('success-toast');
});

const SPACED = { type: 'other', value: 'AB 12', country: 'DE' };
const TYPED = { ...SPACED, value: 'ab12' };
test.each([
  ['row 32: two rows the store keeps as one entry are reported', [SPACED], 'warning-toast', 'success-toast'],
  ['row 33: two such rows the store both keeps are saved', [SPACED, TYPED], 'success-toast', 'warning-toast'],
])('%s', async (_, stored, shown, other) => {
  update.mockResolvedValue({ ...bare, taxIds: stored });
  mountReading([SPACED], { ...bare, taxIds: [SPACED] });
  add();
  press(row(1, 'type'));
  press(`${row(1, 'type')}-other`);
  type(1, TYPED.value);
  save();
  await closed();
  expect(update.mock.calls).toStrictEqual([['7', { taxIds: [SPACED, TYPED], seenTaxIds: [SPACED] }]]);
  expect(screen.getByTestId(shown).textContent).toContain('Hal Holder saved');
  absent(other);
});

test('row 34: a typed repeat of a stored ID is not saved, and removing it is no change', async () => {
  mountReading();
  add();
  type(2, VAT.value);
  save();
  expect(await errorText()).toBe('The same tax ID is in the list twice. Remove one of them, then save again.');
  expect(onClose).not.toHaveBeenCalled();
  press(row(2, 'remove'));
  save();
  expect(get).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  closedUnsaved();
});

test('row 35: a read that answers after the dialog went to another customer sends nothing', async () => {
  let answer!: (customer: Customer) => void;
  const { rerender } = mountReading();
  get.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  type(1, NEW_PIVA.value);
  save();
  expect(get.mock.calls).toEqual([['7']]);
  rerender(tree({ ...bare, id: '8', name: 'Ida Other', taxIds: [X] }, undefined, get));
  await act(async () => { answer(holder); });
  expect(update).not.toHaveBeenCalled();
  expect(numbers()).toEqual([X.value]);
  expect(onClose).not.toHaveBeenCalled();
  noToast();
});

// Closing with typed changes asks first (#851, point 9).
const cancel = () => press('customer-editor-cancel');
const escape = () => fireEvent.keyDown(input('Phone number'), { key: 'Escape' });
// The scrim has no testID: it is the element before the panel, and its child is the overlay that takes the press.
const scrim = () => fireEvent.click(screen.getByTestId('edit-customer-dialog').previousElementSibling!.firstElementChild!);
/** The question is there, over a dialog that is still open. */
function asked() {
  const question = within(screen.getByTestId('customer-unsaved'));
  expect(question.getByText('Leave without saving?')).toBeTruthy();
  expect(question.getByText('What you changed for this customer is not saved yet.')).toBeTruthy();
  expect(screen.getByTestId('customer-unsaved-keep').textContent).toBe('Keep editing');
  expect(screen.getByTestId('customer-unsaved-leave').textContent).toBe('Leave without saving');
  expect(screen.getByTestId('edit-customer-dialog')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
}
function askedAfterPhone() {
  mount();
  typeInto('Phone number', '456');
  cancel();
  asked();
}

test('U-1: Cancel with a typed phone asks first', () => {
  askedAfterPhone();
  expect(update).not.toHaveBeenCalled();
});

test.each([['Escape', escape], ['the scrim', scrim]])('U-2: %s with a typed phone asks first, and untouched closes at once', async (_, leave) => {
  mount();
  typeInto('Phone number', '456');
  leave();
  asked();
  cleanup();
  mount();
  leave();
  await closed();
  absent('customer-unsaved');
});

test.each([
  ['Keep editing', () => press('customer-unsaved-keep')],
  ['Escape on the question', () => fireEvent.keyDown(screen.getByTestId('customer-unsaved'), { key: 'Escape' })],
])('U-3: %s keeps what was typed, and Save then closes without a question', async (_, keep) => {
  askedAfterPhone();
  keep();
  absent('customer-unsaved');
  expect(onClose).not.toHaveBeenCalled();
  expect(input('Phone number').value).toBe('456');
  save();
  await closed();
  absent('customer-unsaved');
  expect(update.mock.calls).toStrictEqual([['7', { phone: '456' }]]);
});

test('U-4: Leave without saving closes once and sends nothing', async () => {
  askedAfterPhone();
  press('customer-unsaved-leave');
  await closed();
  absent('customer-unsaved');
  absent('edit-customer-dialog');
  expect(update).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  noToast();
});

const HOME = { address1: 'Weg 1', city: 'Berlin', country: 'DE' };
const city = (side: string) => () => {
  press(`customer-editor-form-addresses-${side}-edit`);
  fireEvent.change(field(`customer-editor-form-addresses-${side}-city`), { target: { value: 'Bonn' } });
};
test.each<[string, () => void, Customer?]>([
  ['a company', () => fireEvent.change(screen.getByText('Company').parentElement!.querySelector('input')!, { target: { value: 'Holder Co' } })],
  ['an emptied email', () => typeInto('email@example.com', '')],
  ['an email that is not valid', () => typeInto('email@example.com', 'hal@')],
  ['a changed tax ID', () => type(0, NEW_VAT.value)],
  ['a removed tax ID', () => press(row(0, 'remove'))],
  ['a billing city', city('billing'), { ...holder, billing: HOME }],
  ['a shipping city', city('shipping'), { ...holder, shipping: HOME }],
])('U-5: Cancel after %s asks first', (_, change, customer) => {
  mount(customer);
  change();
  cancel();
  asked();
});

test.each<[string, () => void, Customer?]>([
  ['nothing', () => {}],
  ['an added empty tax ID row', add],
  ['a phone typed and typed back', () => { typeInto('Phone number', '456'); typeInto('Phone number', '123'); }],
  ['a space after the phone', () => typeInto('Phone number', '123 ')],
  ['nothing on a stored name with spaces round it', () => {}, { ...holder, firstName: ' Hal ' }],
])('U-6: Cancel after %s closes at once', async (_, change, customer) => {
  mount(customer);
  change();
  cancel();
  absent('customer-unsaved');
  await closed();
});

test('U-7: Cancel after a save the store refused asks first', async () => {
  update.mockRejectedValue(new CustomerServiceError('invalid', 'No'));
  mount();
  typeInto('Phone number', '456');
  save();
  expect(await errorText()).toBe('The store refused: No');
  cancel();
  asked();
});

test("U-8: after the store's tax IDs changed only the cashier's own number is a change", async () => {
  mountReading([VAT, PIVA, OTHER]);
  type(1, NEW_PIVA.value);
  save();
  expect(await errorText()).toBe(CHANGED);
  cancel();
  asked();
  press('customer-unsaved-keep');
  press(row(3, 'remove'));
  cancel();
  absent('customer-unsaved');
  await closed();
});
