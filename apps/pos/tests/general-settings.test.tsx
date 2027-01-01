import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { PortalHost } from '@tallyui/primitives';
import { GeneralSettings, languageLabel, type DefaultCustomerControl } from '../components/settings/general-settings';
import { TaxSettings } from '../components/settings/tax-settings';
import { RegisterSwitch } from '../components/register-controls';
import { saveDefaultCustomerSetting, useDefaultCustomerSetting, type DefaultCustomerSetting } from '../lib/customers/default-customer';
import { useRegisterSessionsSetting } from '../lib/register/register-setting';
import { classesOf } from './classes-of';
import { memoryStorage } from './memory-storage';

// No RegisterProvider here: useRegister is null (no register section) unless a test hands General a register.
const held = vi.hoisted(() => ({ register: null as null | { setting: boolean; setSetting: (on: boolean) => boolean } }));
vi.mock('../lib/register/register-context', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/register/register-context')>(),
  useRegister: () => held.register,
}));

beforeEach(() => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 900, height: 800, scale: 1, fontScale: 1 });
});

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); held.register = null; });

const siteHome = 'https://shop.example/';
const store = { id: 1, name: 'Corner Café', currency: 'USD', locale: 'en_US' };
const value = (id: string) => screen.getByTestId(`settings-general-locked-${id}-value`).textContent;

test('the Store group reads the base address after the store name', () => {
  render(<GeneralSettings siteHome={siteHome}
    store={{ ...store, address: { country: 'US', state: 'AL', city: 'Birmingham', postcode: '12345' } }} />);
  expect(value('store_country')).toBe('United States (US)');
  expect(value('store_state')).toBe('Alabama');
  expect(value('store_city')).toBe('Birmingham');
  expect(value('store_postcode')).toBe('12345');
  const group = within(screen.getByTestId('settings-general-store'));
  expect(group.getAllByText(/^Store (Name|Base (Country|State|City|Postcode))$/).map(node => node.textContent)).toEqual([
    'Store Name', 'Store Base Country', 'Store Base State', 'Store Base City', 'Store Base Postcode',
  ]);
});

test('a store with no address reads a dash on each base-address row', () => {
  render(<GeneralSettings store={store} siteHome={siteHome} />);
  for (const id of ['store_country', 'store_state', 'store_city', 'store_postcode']) expect(value(id)).toBe('—');
});

test('Language sits under Localization and Currency under Currency & numbers', () => {
  render(<GeneralSettings store={store} siteHome={siteHome} />);
  const store_ = screen.getByTestId('settings-general-store');
  const localization = screen.getByTestId('settings-general-localization');
  const currency = screen.getByTestId('settings-general-currency');
  expect(within(localization).getByText('Localization')).not.toBeNull();
  expect(within(localization).getByTestId('settings-general-locked-locale-value').textContent).toBe('en_US');
  expect(within(currency).getByText('Currency & numbers')).not.toBeNull();
  expect(within(currency).getByTestId('settings-general-locked-currency-value').textContent).toBe('USD');
  expect(within(store_).queryByTestId('settings-general-locked-locale')).toBeNull();
  expect(within(store_).queryByTestId('settings-general-locked-currency')).toBeNull();
});

const gee = { id: '7', name: 'Gee Four', email: 'gee@example.invalid' };
function renderDefaultCustomer(setting: DefaultCustomerSetting, customer: DefaultCustomerControl['customer'] = null, stored = true) {
  const onChange = vi.fn<DefaultCustomerControl['onChange']>(() => stored);
  const source = { search: vi.fn().mockResolvedValue([gee]), create: vi.fn().mockResolvedValue(gee) };
  // The customer dropdown is a popover, drawn in the portal host.
  render(<><GeneralSettings store={store} siteHome={siteHome} defaultCustomer={{ setting, customer, source, onChange }} /><PortalHost /></>);
  return { onChange, source };
}
const defaultRow = () => within(screen.getByTestId('settings-general-default_customer'));

test('Default Customer and "is cashier" sit under Localization after Language, with v2\'s help text', () => {
  renderDefaultCustomer({ customerId: 0, isCashier: false });
  const localization = within(screen.getByTestId('settings-general-localization'));
  // The demo's "Cashier", capitalised (v2's core.json string is lower case).
  expect(localization.getAllByText(/^(Language|Default Customer|Default Customer is Cashier)$/).map(node => node.textContent))
    .toEqual(['Language', 'Default Customer', 'Default Customer is Cashier']);
  expect(screen.getByLabelText('Default Customer is Cashier')).not.toBeNull();
  expect(defaultRow().getByText('Pre-selected on every new cart.')).not.toBeNull();
  expect(localization.getByTestId('settings-general-default_customer_is_cashier')).not.toBeNull();
});

test('the Default Customer select shows the stored customer, picks another, and keeps Guest choosable', async () => {
  const { onChange } = renderDefaultCustomer({ customerId: 3, isCashier: false }, { id: '3', name: 'Anna Bell' });
  expect(defaultRow().getByRole('button', { name: 'Default Customer: Anna Bell' })).not.toBeNull();
  fireEvent.click(defaultRow().getByTestId('settings-general-default_customer-select'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  expect(onChange).toHaveBeenLastCalledWith({ customerId: 7, isCashier: false });
  expect(defaultRow().getByRole('button', { name: 'Default Customer: Gee Four' })).not.toBeNull();
  fireEvent.click(defaultRow().getByTestId('settings-general-default_customer-select'));
  await act(async () => { fireEvent.click(screen.getByTestId('customer-option-guest')); });
  expect(onChange).toHaveBeenLastCalledWith({ customerId: 0, isCashier: false });
  expect(defaultRow().getByRole('button', { name: 'Default Customer: Guest' })).not.toBeNull();
});

test('the Default Customer select is v2\'s field box with a chevron, not the cart chip', () => {
  renderDefaultCustomer({ customerId: 0, isCashier: false }, null);
  const select = defaultRow().getByTestId('settings-general-default_customer-select');
  expect(select.textContent).toBe('Guest');
  expect(classesOf('settings-general-default_customer-select')).toEqual(expect.arrayContaining(['h-11', 'w-full', 'rounded-lg', 'border-border']));
  expect(classesOf('settings-general-default_customer-select')).not.toContain('rounded-full');
  expect(within(select).getByTestId('settings-general-default_customer-select-chevron')).not.toBeNull();
  expect(defaultRow().queryByTestId('cart-customer-name')).toBeNull();
  expect(defaultRow().queryByTestId('cart-customer-initials')).toBeNull();
  expect(defaultRow().queryByText('Customer', { exact: true })).toBeNull();
});

test('a disabled Default Customer select is the same field box, dimmed as v2\'s', () => {
  renderDefaultCustomer({ customerId: 0, isCashier: true });
  const select = defaultRow().getByTestId('settings-general-default_customer-select');
  expect(select.textContent).toBe('Guest');
  expect(classesOf('settings-general-default_customer-select')).toEqual(expect.arrayContaining(['h-11', 'w-full', 'opacity-45']));
  expect(within(select).getByTestId('settings-general-default_customer-select-chevron')).not.toBeNull();
});

test('the enabled Default Customer select is not dimmed', () => {
  renderDefaultCustomer({ customerId: 0, isCashier: false });
  expect(classesOf('settings-general-default_customer-select')).not.toContain('opacity-45');
});

test('turning "is cashier" on saves it and disables the Default Customer select', () => {
  const { onChange } = renderDefaultCustomer({ customerId: 7, isCashier: false }, gee);
  fireEvent.click(screen.getByTestId('settings-general-default_customer_is_cashier-switch'));
  expect(onChange).toHaveBeenLastCalledWith({ customerId: 7, isCashier: true });
});

test('while "is cashier" is on, the Default Customer select is disabled and shows the stored customer', () => {
  const { onChange, source } = renderDefaultCustomer({ customerId: 7, isCashier: true }, gee);
  expect(defaultRow().queryByTestId('cart-customer-name')).toBeNull();
  const select = defaultRow().getByTestId('settings-general-default_customer-select');
  expect(select.getAttribute('aria-disabled')).toBe('true');
  expect(select.textContent).toBe('Gee Four');
  fireEvent.click(select);
  expect(screen.queryByPlaceholderText('Search Customers')).toBeNull();
  expect(source.search).not.toHaveBeenCalled();
  expect((screen.getByTestId('settings-general-default_customer_is_cashier-switch') as HTMLElement)
    .getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByTestId('settings-general-default_customer_is_cashier-switch'));
  expect(onChange).toHaveBeenLastCalledWith({ customerId: 7, isCashier: false });
});

test('the number format rows are locked under Currency & numbers, after Currency, in v2\'s order', () => {
  render(<GeneralSettings siteHome={siteHome} store={{ ...store,
    numberFormat: { position: 'left_space', thousandSeparator: '.', decimalSeparator: ',', decimals: 3 } }} />);
  const currency = within(screen.getByTestId('settings-general-currency'));
  expect(currency.getAllByText(/^(Currency|Currency Position|Decimal Separator|Number of Decimals|Thousand Separator)$/)
    .map(node => node.textContent))
    .toEqual(['Currency', 'Currency Position', 'Decimal Separator', 'Number of Decimals', 'Thousand Separator']);
  expect(value('currency_pos')).toBe('Left with space');
  expect(value('price_thousand_sep')).toBe('.');
  expect(value('price_decimal_sep')).toBe(',');
  expect(value('price_num_decimals')).toBe('3');
  for (const id of ['currency_pos', 'price_thousand_sep', 'price_decimal_sep', 'price_num_decimals']) {
    expect(currency.getByTestId(`settings-general-locked-${id}-open`)).not.toBeNull();
    expect(within(screen.getByTestId(`settings-general-locked-${id}`)).getByText('Set in WooCommerce')).not.toBeNull();
  }
});

test.each([['left', 'Left'], ['right', 'Right'], ['left_space', 'Left with space'], ['right_space', 'Right with space']] as const)(
  'Currency Position %j reads %j', (position, label) => {
    render(<GeneralSettings siteHome={siteHome} store={{ ...store, numberFormat: { position } }} />);
    expect(value('currency_pos')).toBe(label);
  });

test('an empty thousand separator reads as a dash, and 0 decimals as 0', () => {
  render(<GeneralSettings siteHome={siteHome} store={{ ...store, numberFormat: { thousandSeparator: '', decimals: 0 } }} />);
  expect(value('price_thousand_sep')).toBe('—');
  expect(value('price_num_decimals')).toBe('0');
  expect(value('currency_pos')).toBe('—');
});

// The classes on every component between a row and its section, the section's own excluded (classes-of.ts' fiber walk).
type Fiber = { memoizedProps?: { testID?: string; className?: unknown }; return?: Fiber };
function classesBetween(rowID: string, sectionID: string): string[] {
  const node = screen.getByTestId(rowID) as unknown as Record<string, Fiber>;
  const found: string[] = [];
  let fiber: Fiber | undefined = node[Object.keys(node).find(name => name.startsWith('__reactFiber$'))!];
  for (; fiber && fiber.memoizedProps?.testID !== sectionID; fiber = fiber.return) {
    const { className } = fiber.memoizedProps ?? {};
    if (typeof className === 'string') found.push(...className.split(/\s+/));
  }
  expect(fiber).toBeDefined();
  return found;
}

test("a row's key is v2's muted key rank in its 256 / 288 column, not a bold label", () => {
  render(<GeneralSettings store={store} siteHome={siteHome} />);
  const label = classesOf('settings-general-locked-name-label');
  expect(label).toEqual(expect.arrayContaining(['text-muted-foreground', 'text-sm']));
  expect(label).not.toContain('font-bold');
  expect(label).not.toContain('font-medium');
  expect(classesOf('settings-general-locked-name-key')).toEqual(expect.arrayContaining(['w-64', 'lg:w-72']));
});

test('no section boxes its rows: they sit flat on the page card, later sections under a rule', () => {
  renderDefaultCustomer({ customerId: 0, isCashier: false });
  for (const [row, section] of [
    ['settings-general-locked-name', 'settings-general-store'],
    ['settings-general-default_customer', 'settings-general-localization'],
    ['settings-general-locked-currency', 'settings-general-currency'],
  ]) {
    expect(classesBetween(row, section)).not.toContain('border');
    expect(classesBetween(row, section)).not.toContain('rounded-lg');
  }
  expect(classesOf('settings-general-store')).not.toContain('border-t');
  expect(classesOf('settings-general-localization')).toEqual(expect.arrayContaining(['border-t', 'pt-4']));
  cleanup();
  render(<TaxSettings settings={{ pricesIncludeTax: true }} siteHome={siteHome} />);
  expect(classesBetween('settings-tax-locked-calc_taxes', 'settings-tax-calculation')).not.toContain('border');
  expect(classesOf('settings-tax-locked-calc_taxes-label')).toContain('text-muted-foreground');
});

test('Language reads the language name, and the bare code when Intl cannot name it', () => {
  render(<GeneralSettings store={{ ...store, locale: 'en-US' }} siteHome={siteHome} />);
  expect(value('locale')).toBe('English (US)');
  expect(languageLabel('fr-FR')).toBe('français (France)');
  // A WordPress `en_US` is no BCP 47 tag, and Intl throws; so does a runtime with no DisplayNames.
  expect(languageLabel('en_US')).toBe('en_US');
  expect(languageLabel(undefined)).toBeUndefined();
  cleanup();
  vi.spyOn(Intl, 'DisplayNames').mockImplementation(() => { throw new TypeError('Intl.DisplayNames is not a constructor'); });
  render(<GeneralSettings store={{ ...store, locale: 'en-US' }} siteHome={siteHome} />);
  expect(value('locale')).toBe('en-US');
});

test('each Open link ends in v2\'s ↗ (tabler openExternal at 14 px), on General and Tax alike', () => {
  render(<GeneralSettings store={store} siteHome={siteHome} />);
  const icon = within(screen.getByTestId('settings-general-locked-locale-open')).getByTestId('settings-general-locked-locale-open-icon');
  expect(icon.querySelector('path')?.getAttribute('d')).toBe('M12 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6m-7 1 9-9m-5 0h5v5');
  expect(icon.getAttribute('width')).toBe('14');
  expect(screen.getByTestId('settings-general-locked-locale-open').textContent).toBe('Open');
  cleanup();
  render(<TaxSettings settings={{ pricesIncludeTax: true }} siteHome={siteHome} />);
  expect(screen.getByTestId('settings-tax-locked-calc_taxes-open-icon')).not.toBeNull();
});

test('the base country and state read WooCommerce\'s names; an unknown country draws a dash and keeps the state code', () => {
  render(<GeneralSettings siteHome={siteHome} store={{ ...store, address: { country: 'AU', state: 'NSW' } }} />);
  expect(value('store_country')).toBe('Australia');
  expect(value('store_state')).toBe('New South Wales');
  cleanup();
  render(<GeneralSettings siteHome={siteHome} store={{ ...store, address: { country: 'ZZ', state: 'Q1' } }} />);
  expect(value('store_country')).toBe('—');
  expect(value('store_state')).toBe('Q1');
});

// v2 general.tsx:178-182 with form/saved-mark.tsx: a changed setting shows "Saved" beside its key for 1200 ms.
function marks(): string[] {
  return screen.queryAllByTestId(/^(saved|failed)-\w+$/).map(node => node.getAttribute('data-testid')!);
}

test('flipping "Default Customer is Cashier" shows Saved inside that row\'s key, and no other mark', () => {
  vi.useFakeTimers();
  renderDefaultCustomer({ customerId: 7, isCashier: false }, gee);
  expect(marks()).toEqual([]);
  fireEvent.click(screen.getByTestId('settings-general-default_customer_is_cashier-switch'));
  expect(marks()).toEqual(['saved-default_customer_is_cashier']);
  expect(screen.getByTestId('settings-general-default_customer_is_cashier-key')
    .contains(screen.getByTestId('saved-default_customer_is_cashier'))).toBe(true);
  expect(screen.getByTestId('saved-default_customer_is_cashier').textContent).toBe('Saved');
});

test('the General Saved mark clears after 1200 ms', () => {
  vi.useFakeTimers();
  renderDefaultCustomer({ customerId: 7, isCashier: false }, gee);
  fireEvent.click(screen.getByTestId('settings-general-default_customer_is_cashier-switch'));
  act(() => { vi.advanceTimersByTime(1199); });
  expect(marks()).toEqual(['saved-default_customer_is_cashier']);
  act(() => { vi.advanceTimersByTime(1); });
  expect(marks()).toEqual([]);
});

test('choosing a customer in the Default Customer select shows Saved beside it', async () => {
  renderDefaultCustomer({ customerId: 3, isCashier: false }, { id: '3', name: 'Anna Bell' });
  fireEvent.click(defaultRow().getByTestId('settings-general-default_customer-select'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  expect(marks()).toEqual(['saved-default_customer']);
  expect(screen.getByTestId('settings-general-default_customer-key').contains(screen.getByTestId('saved-default_customer'))).toBe(true);
});

test('choosing the customer already stored marks nothing', async () => {
  const { onChange } = renderDefaultCustomer({ customerId: 7, isCashier: false }, gee);
  fireEvent.click(defaultRow().getByTestId('settings-general-default_customer-select'));
  fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
  fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  expect(onChange).toHaveBeenLastCalledWith({ customerId: 7, isCashier: false });
  expect(marks()).toEqual([]);
});

test('flipping the register switch shows Saved inside its row', () => {
  vi.useFakeTimers();
  const setSetting = vi.fn(() => true);
  held.register = { setting: false, setSetting };
  render(<GeneralSettings store={store} siteHome={siteHome} />);
  expect(marks()).toEqual([]);
  fireEvent.click(within(screen.getByTestId('settings-general-register')).getByRole('switch', { name: 'Use register sessions' }));
  expect(setSetting).toHaveBeenCalledWith(true);
  expect(marks()).toEqual(['saved-register']);
  expect(screen.getByTestId('register-switch-row').contains(screen.getByTestId('saved-register'))).toBe(true);
});

// v2 saved-mark.tsx: a write the device refused shows "Not saved" instead.
const refuseWrites = () => vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage is full'); });

test('H-6: an "is Cashier" flip the device refused shows Not saved, and no Saved', () => {
  renderDefaultCustomer({ customerId: 7, isCashier: false }, gee, false);
  fireEvent.click(screen.getByTestId('settings-general-default_customer_is_cashier-switch'));
  expect(marks()).toEqual(['failed-default_customer_is_cashier']);
});

test('H-7: a customer the device refused shows Not saved, and the select shows the one in force', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  saveDefaultCustomerSetting(siteHome, { customerId: 3, isCashier: false });
  const source = { search: vi.fn().mockResolvedValue([gee]), create: vi.fn().mockResolvedValue(gee) };
  function Host() {
    const [setting, onChange] = useDefaultCustomerSetting(siteHome, { defaultCustomerId: 0 });
    const customer = setting!.customerId === 7 ? gee : { id: '3', name: 'Anna Bell' };
    return <GeneralSettings store={store} siteHome={siteHome} defaultCustomer={{ setting: setting!, customer, source, onChange }} />;
  }
  render(<><Host /><PortalHost /></>);
  const pickGee = async () => {
    fireEvent.click(defaultRow().getByTestId('settings-general-default_customer-select'));
    fireEvent.change(screen.getByPlaceholderText('Search Customers'), { target: { value: 'gee' } });
    fireEvent.click(await screen.findByLabelText('Gee Four, gee@example.invalid'));
  };
  const refused = refuseWrites();
  await pickGee();
  expect(marks()).toEqual(['failed-default_customer']);
  expect(defaultRow().getByTestId('failed-default_customer').textContent).toBe('Not saved');
  expect(defaultRow().getByRole('button', { name: 'Default Customer: Anna Bell' })).not.toBeNull();
  refused.mockRestore();
  await pickGee();
  expect(marks()).toEqual(['saved-default_customer']);
  expect(defaultRow().getByRole('button', { name: 'Default Customer: Gee Four' })).not.toBeNull();
});

test('H-8: a register switch the device refused shows Not saved inside its row and still follows the cashier', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  function Host() {
    const [setting, setSetting] = useRegisterSessionsSetting();
    held.register = { setting, setSetting };
    return <GeneralSettings store={store} siteHome={siteHome} />;
  }
  render(<Host />);
  refuseWrites();
  const control = () => screen.getByRole('switch', { name: 'Use register sessions' });
  fireEvent.click(control());
  expect(marks()).toEqual(['failed-register']);
  expect(screen.getByTestId('register-switch-row').contains(screen.getByTestId('failed-register'))).toBe(true);
  expect(control().getAttribute('aria-checked')).toBe('false');
});

test('R-8: outside a settings page the register switch draws no mark', () => {
  const setSetting = vi.fn(() => false);
  held.register = { setting: false, setSetting };
  render(<RegisterSwitch />);
  fireEvent.click(screen.getByRole('switch', { name: 'Use register sessions' }));
  expect(setSetting).toHaveBeenCalledWith(true);
  expect(marks()).toEqual([]);
});
