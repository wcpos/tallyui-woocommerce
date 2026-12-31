// The Add customer form takes tax IDs, drawn as in the cart (PARITY 80 and 171).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CustomerServiceError, type Customer, type CustomerInput } from '@tallyui/core';
import { PortalHost } from '@tallyui/primitives';
import { AddCustomerDialog, type AddCustomerDialogProps } from '../components/add-customer-dialog';
import { Toaster } from '../components/toaster';
import { dismissToast } from '../lib/toast/toast';

const EMAIL = 'ann@example.invalid';
const VAT = { type: 'eu_vat', value: 'DE123456789', country: 'DE' };
const ADDRESSES = 'customer-form-addresses';
const create = vi.fn<(input: CustomerInput) => Promise<Customer>>();
const onClose = vi.fn();

beforeEach(() => {
  create.mockReset().mockImplementation(async input => ({ id: '9', name: 'Ann Example', ...input }));
  onClose.mockReset();
});
afterEach(() => { act(() => dismissToast()); cleanup(); });

const mount = (props: Partial<AddCustomerDialogProps> = { defaultCountry: 'DE' }) =>
  render(<><AddCustomerDialog source={{ search: async () => [], create }} onClose={onClose} {...props} /><PortalHost /><Toaster /></>);
const press = (testID: string) => fireEvent.click(screen.getByTestId(testID));
const field = (testID: string) => screen.getByTestId(testID) as HTMLInputElement;
const row = (index: number, part: string) => `customer-tax-ids-${index}-${part}`;
const type = (index: number, value: string) => fireEvent.change(field(row(index, 'value')), { target: { value } });
const typeInto = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
const add = () => press('customer-tax-ids-add');
function pick(testID: string, value: string) {
  press(testID);
  press(`${testID}-${value}`);
}
const shown = (index: number) => [screen.getByTestId(row(index, 'type')).textContent, field(row(index, 'country')).value, field(row(index, 'value')).value];
const absent = (testID: string) => expect(screen.queryByTestId(testID)).toBeNull();
function submit() {
  typeInto('email@example.com', EMAIL);
  press('customer-form-add');
}
/** Saves, and gives what the store was sent. */
async function save() {
  submit();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  return create.mock.calls[0][0];
}

test("row 1: the section starts empty, and Add offers the type and country of the store", () => {
  mount();
  expect(within(screen.getByTestId('customer-form-body')).getByTestId('customer-tax-ids').textContent).toBe('Tax IDsAdd tax ID');
  add();
  expect(shown(0)).toEqual(['EU VAT', 'DE', '']);
  absent(row(0, 'warning'));
});

test('row 2: the billing country goes before the store, and a later one is for new rows only', () => {
  mount();
  press(`${ADDRESSES}-billing-add`);
  pick(`${ADDRESSES}-billing-country`, 'IT');
  add();
  expect(shown(0)).toEqual(['Italy P. IVA', 'IT', '']);
  pick(`${ADDRESSES}-billing-country`, 'ES');
  add();
  expect([shown(0), shown(1)]).toEqual([['Italy P. IVA', 'IT', ''], ['Spain NIF/CIF', 'ES', '']]);
});

test('row 3: without any country a new row is "Other"', () => {
  mount({});
  add();
  expect(shown(0)).toEqual(['Other', '', '']);
});

test('row 4: the ID is sent trimmed, with the other fields', async () => {
  mount();
  typeInto('First name', 'Ann');
  typeInto('Last name', 'Example');
  add();
  type(0, ' DE123456789 ');
  expect(await save()).toStrictEqual({ email: EMAIL, firstName: 'Ann', lastName: 'Example', taxIds: [VAT],
    billing: { firstName: 'Ann', lastName: 'Example', email: EMAIL }, shipping: { firstName: 'Ann', lastName: 'Example' } });
  expect(screen.getByTestId('success-toast').textContent).toContain('Ann Example saved');
  absent('warning-toast');
});

test('row 5: an empty row and a repeat are not sent, and the repeat says so', async () => {
  mount();
  for (let count = 0; count < 3; count++) add();
  type(0, 'DE123456789');
  type(2, 'DE123456789');
  expect(screen.getByTestId(row(2, 'duplicate')).textContent).toBe('This tax ID is already in the list.');
  absent(row(0, 'duplicate'));
  expect((await save()).taxIds).toStrictEqual([VAT]);
});

test.each([['no row', 0], ['only an empty row', 1]])('row 6: with %s the store is sent no tax IDs at all', async (_, rows) => {
  mount();
  for (let count = 0; count < rows; count++) add();
  expect(screen.queryAllByText('Remove')).toHaveLength(rows);
  expect(await save()).not.toHaveProperty('taxIds');
  expect(screen.getByTestId('success-toast')).toBeTruthy();
});

test('row 7: an ID that does not look like its type is warned about and sent', async () => {
  mount();
  add();
  type(0, '123');
  expect(screen.getByTestId(row(0, 'warning')).textContent).toBe('Does not match EU VAT. Example: DE123456789');
  expect((await save()).taxIds).toStrictEqual([{ ...VAT, value: '123' }]);
});

test('row 8: a store that answers without the ID is reported, and the dialog closes', async () => {
  create.mockResolvedValue({ id: '9', name: 'Ann Example', email: EMAIL });
  mount();
  add();
  type(0, 'DE123456789');
  await save();
  const warning = within(screen.getByTestId('warning-toast'));
  expect(warning.getByText('Ann Example saved')).toBeTruthy();
  expect(warning.getByText("The store did not keep every tax ID. Check them in the store's admin.")).toBeTruthy();
  absent('success-toast');
});

test.each<[string, string, string, Partial<Customer>]>([
  ['in unlistedTaxIds', 'eu_vat', 'DE123456789', { unlistedTaxIds: [VAT] }],
  ['with the country in front', 'gb_vat', '123456789', { taxIds: [{ type: 'gb_vat', value: 'GB123456789', country: 'GB' }] }],
])('row 9: an ID the store answers %s was kept', async (_, taxType, value, answer) => {
  create.mockResolvedValue({ id: '9', name: 'Ann Example', email: EMAIL, ...answer });
  mount();
  add();
  if (taxType !== 'eu_vat') pick(row(0, 'type'), taxType);
  type(0, value);
  expect((await save()).taxIds).toMatchObject([{ type: taxType, value }]);
  expect(screen.getByTestId('success-toast')).toBeTruthy();
  absent('warning-toast');
});

const GB_VAT = { type: 'gb_vat', value: 'GB123456789', country: 'GB' };
test.each([
  ['the first only is reported', [VAT], false],
  ['the second only is reported', [GB_VAT], false],
  ['the first and one that was not sent is reported', [VAT, { ...VAT, value: 'DE111111111' }], false],
  ['both, second first, is saved', [GB_VAT, VAT], true],
])('row 14: of two IDs sent, a store that answers %s', async (_, taxIds, kept) => {
  create.mockResolvedValue({ id: '9', name: 'Ann Example', email: EMAIL, taxIds });
  mount();
  add();
  type(0, 'DE123456789');
  add();
  pick(row(1, 'type'), 'gb_vat');
  type(1, 'GB123456789');
  expect((await save()).taxIds).toStrictEqual([VAT, GB_VAT]);
  const toast = within(screen.getByTestId(kept ? 'success-toast' : 'warning-toast'));
  expect(toast.getByText('Ann Example saved')).toBeTruthy();
  if (!kept) expect(toast.getByText("The store did not keep every tax ID. Check them in the store's admin.")).toBeTruthy();
  absent(kept ? 'warning-toast' : 'success-toast');
});

test('row 10: a refused save keeps the dialog and its rows, open for a change', async () => {
  create.mockRejectedValue(new CustomerServiceError('invalid', 'Email in use'));
  mount();
  add();
  type(0, 'DE123456789');
  submit();
  expect((await screen.findByTestId('error-toast')).textContent).toContain('The store refused: Email in use');
  expect(onClose).not.toHaveBeenCalled();
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  expect(field(row(0, 'value')).readOnly).toBe(false);
});

test('row 11: Remove takes its own row only', async () => {
  mount();
  add();
  add();
  type(0, 'DE111111111');
  type(1, 'DE123456789');
  press(row(0, 'remove'));
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  absent(row(1, 'value'));
  expect((await save()).taxIds).toStrictEqual([VAT]);
});

test("row 12: the sale's customer has the IDs as the store answered them", async () => {
  const answered = [{ ...VAT, label: 'VAT' }];
  create.mockResolvedValue({ id: '9', name: 'Ann Example', email: EMAIL, taxIds: answered });
  const onCreated = vi.fn();
  mount({ defaultCountry: 'DE', onCreated });
  add();
  type(0, 'DE123456789');
  await save();
  expect(onCreated).toHaveBeenCalledExactlyOnceWith({ id: '9', name: 'Ann Example', email: EMAIL, taxIds: answered });
});

test('row 13: while the customer is being saved the rows are locked, also for a type list that was open', () => {
  create.mockReturnValue(new Promise<Customer>(() => {}));
  mount();
  add();
  type(0, 'DE123456789');
  press(row(0, 'type'));
  submit();
  press(row(0, 'type-gb_vat'));
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  expect(field(row(0, 'value')).readOnly).toBe(true);
  expect(field(row(0, 'country')).readOnly).toBe(true);
  for (const button of [row(0, 'type'), row(0, 'remove'), 'customer-tax-ids-add']) {
    expect(screen.getByTestId(button).getAttribute('aria-disabled'), button).toBe('true');
    press(button);
  }
  expect(shown(0)).toEqual(['EU VAT', 'DE', 'DE123456789']);
  absent(row(0, 'type-gb_vat'));
  absent(row(1, 'value'));
});
