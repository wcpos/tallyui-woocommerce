// The Edit customer dialog shows and saves tax IDs, drawn as in Add customer (PARITY 170). Rows 1 to 16 are the spec's.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConnectorUnauthorizedError, CustomerTaxIdsChangedError, type Customer, type CustomerPatch } from '@tallyui/core';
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
const onClose = vi.fn();
const onSaved = vi.fn();
beforeEach(() => {
  // A store that keeps what it is sent.
  update.mockReset().mockImplementation(async (_, { seenTaxIds, ...patch }) => ({ ...(seenTaxIds ? bare : holder), ...patch }));
  onClose.mockReset();
  onSaved.mockReset();
});
afterEach(() => { act(() => dismissToast()); cleanup(); });

/** The dialog in a parent that takes it away on close, as the Customers screen does. */
function Parent({ customer }: { customer: Customer }) {
  const [open, setOpen] = useState(true);
  return open ? <EditCustomerDialog customer={customer} update={update} defaultCountry="DE" onSaved={onSaved}
    onClose={() => { onClose(); setOpen(false); }} /> : null;
}
const mount = (customer = holder, status: OnlineStatus = 'online-website-available') => render(
  <OnlineStatusContext.Provider value={{ status }}><Parent customer={customer} /><PortalHost /><Toaster /></OnlineStatusContext.Provider>);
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

test.each([
  ['without the new one', { taxIds: [PIVA] }],
  ['with one that was not sent', { taxIds: [NEW_VAT, PIVA], unlistedTaxIds: [X] }],
])('row 10: a store that answers %s is reported, and the dialog closes', async (_, answer) => {
  const saved = { ...bare, ...answer };
  update.mockResolvedValue(saved);
  mount();
  type(0, 'DE999999999');
  save();
  await closed();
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
