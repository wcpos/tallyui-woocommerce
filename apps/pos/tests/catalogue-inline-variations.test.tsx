import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { CatalogueView } from '../components/catalogue-view';
import type { CatalogueViewProps } from '../components/catalogue-view';
import { SaleScreen } from '../components/sale-screen';
import { CATALOGUE_VIEW_KEY, loadCatalogueView } from '../lib/catalogue/catalogue-view-state';
import { noTaxSettings } from './fixtures/store-settings';
import products from './fixtures/products.json';
import stores from './fixtures/stores.json';
import variations from './fixtures/variations.json';
import { cartTabCount } from './phone-tabs-helpers';
import { classesOf } from './classes-of';

// v2's `variationsStyle: 'inline'` in grid view (tiles/inline-variable-tile.tsx): a variable product's tile opens a
// popover holding the variation picker; Add puts the variation in the cart and closes it.
let data: Map<string, string>;
const view = (state: object) => data.set(CATALOGUE_VIEW_KEY, JSON.stringify(state));
beforeEach(() => {
  data = new Map();
  view({ browseBy: 'all', variationsStyle: 'inline' });
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// T-Shirt (102, Merch) with three full variants: S / Black (104), S / White (105), M / Black (106).
const attributes = [
  { id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] },
  { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] },
];
const docs = variations.documents.map(doc => ({ ...doc.payload, barcode: doc.payload.global_unique_id }));
const shirt = { ...products[2], attributes, variation_docs: docs };
// As catalogue-drill-in.test: 105 leaves Size open ("Any").
const anySize = { ...shirt, variation_docs: [docs[0], { ...docs[1], attributes: [{ id: 0, name: 'Colour', slug: 'colour', option: 'White' }] }] };
// Over 10 values: a searchable combobox (variation-picker.test's manyShirt).
const colours = ['Black', 'White', 'Red', 'Green', 'Blue', 'Yellow', 'Purple', 'Orange', 'Pink', 'Brown', 'Grey'];
const shirtIn = (options: string[]) => ({ ...shirt, attributes: [attributes[0], { ...attributes[1], options }] });

function renderView(items: unknown[] = [products[0], shirt], extra: Partial<CatalogueViewProps> = {}) {
  const onSelect = vi.fn(), onAddEntry = vi.fn();
  render(<><CatalogueView connector={createWooCommerceConnector()} currency={stores[0].currency} products={items}
    storeName={stores[0].name} cashierName="Paul" status="ready" onSignOut={() => {}} onSelect={onSelect} onAddEntry={onAddEntry} {...extra} />
  <PortalHost /></>);
  return { onSelect, onAddEntry };
}
const variationTiles = () => screen.queryAllByTestId(/^variation-tile-\d+$/);
const openPopover = () => fireEvent.click(screen.getByTestId('variable-product-tile-102'));
const popover = () => screen.queryByTestId('variations-popover-102');
const pick = (value: string) => fireEvent.click(within(popover()!).getByText(value));
const add = () => fireEvent.click(screen.getByTestId('variation-popover-add-to-cart'));

test('in inline mode a grid tap opens the variations popover with the bare picker, and does not drill in', () => {
  const { onSelect, onAddEntry } = renderView();
  openPopover();
  expect(within(popover()!).getByTestId('variation-picker')).not.toBeNull();
  expect(variationTiles()).toEqual([]);
  expect(screen.queryByTestId('drill-back')).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  expect(onAddEntry).not.toHaveBeenCalled();
  expect(within(popover()!).queryByText('Cancel')).toBeNull();
  expect(within(popover()!).queryByText('T-Shirt')).toBeNull();
});

test('choosing S and Black then Add passes the entry for 104 once and closes the popover', () => {
  const { onAddEntry } = renderView();
  openPopover();
  pick('S');
  pick('Black');
  add();
  expect(onAddEntry).toHaveBeenCalledTimes(1);
  expect(onAddEntry.mock.calls[0][0].variant.id).toBe('104');
  expect(popover()).toBeNull();
});

test('on a phone the variations open as a bottom sheet, and Add passes the entry and closes it', async () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  const { onAddEntry } = renderView();
  openPopover();
  expect(classesOf('variations-popover-102')).toContain('bottom-0');
  pick('S');
  pick('Black');
  add();
  expect(onAddEntry).toHaveBeenCalledTimes(1);
  expect(onAddEntry.mock.calls[0][0].variant.id).toBe('104');
  // The sheet leaves the page once its exit has played.
  await waitFor(() => expect(popover()).toBeNull());
});

test('on a phone a product with a searchable option keeps the anchored panel, and Add passes the entry and closes it', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  const { onAddEntry } = renderView([shirtIn(colours)]);
  openPopover();
  expect(classesOf('variations-popover-102')).toContain('max-w-80');
  expect(classesOf('variations-popover-102')).not.toContain('bottom-0');
  fireEvent.click(screen.getByTestId('variation-combobox-Colour'));
  fireEvent.change(screen.getByTestId('variation-combobox-search'), { target: { value: 'whi' } });
  expect(screen.queryAllByTestId(/^variation-option-/).map(option => option.textContent)).toEqual(['White']);
  fireEvent.click(screen.getByTestId('variation-option-White'));
  pick('S');
  add();
  expect(onAddEntry).toHaveBeenCalledTimes(1);
  expect(onAddEntry.mock.calls[0][0].variant.id).toBe('105');
  expect(popover()).toBeNull();
});

test('on a phone a product with exactly ten values in an option opens as a bottom sheet', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
  renderView([shirtIn(colours.slice(0, 10))]);
  openPopover();
  expect(classesOf('variations-popover-102')).toContain('bottom-0');
});

test('with no variationsStyle stored the tap drills in, with no popover', () => {
  view({ browseBy: 'all' });
  renderView();
  fireEvent.click(screen.getByTestId('product-tile-102'));
  expect(screen.getByTestId('variation-tile-104')).not.toBeNull();
  expect(screen.queryByTestId('variable-product-tile-102')).toBeNull();
  expect(popover()).toBeNull();
});

test('Escape closes an open popover without adding', () => {
  const { onAddEntry } = renderView();
  openPopover();
  expect(popover()).not.toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(popover()).toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('a touch that scrolls outside keeps the popover open, and a tap outside closes it without adding', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
  const { onAddEntry } = renderView();
  openPopover();
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  fireEvent.pointerCancel(document.body, { pointerType: 'touch' });
  expect(popover()).not.toBeNull();
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  fireEvent.click(document.body, { detail: 1 });
  expect(popover()).toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('on a phone a tap on the scrim closes the variations sheet without adding', async () => {
  // No mock: jsdom's window has no width, so the library takes it for a phone.
  const { onAddEntry } = renderView();
  openPopover();
  expect(popover()!.getAttribute('aria-modal')).toBe('true');
  // The anchored panel is aria-modal too; only the sheet sits on the window's bottom edge.
  expect(classesOf('variations-popover-102')).toContain('bottom-0');
  // The scrim has no testID: it is the element before the panel, and its child is the overlay that takes the press.
  fireEvent.click(popover()!.previousElementSibling!.firstElementChild!);
  // The sheet leaves the page once its exit has played.
  await waitFor(() => expect(popover()).toBeNull());
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('in a category level Escape closes only the popover; the level stays', () => {
  view({ browseBy: 'categories', variationsStyle: 'inline' });
  const { onAddEntry } = renderView();
  fireEvent.click(screen.getByTestId('browse-term-27'));
  openPopover();
  expect(popover()).not.toBeNull();
  fireEvent.keyDown(screen.getByTestId('variable-product-tile-102'), { key: 'Escape' });
  expect(popover()).toBeNull();
  expect(screen.queryByTestId('browse-root')).toBeNull();
  expect(screen.getByTestId('products-breadcrumb').textContent).toBe('CategoriesMerch');
  expect(onAddEntry).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId('product-tile-102'), { key: 'Escape' });
  expect(screen.getByTestId('browse-root')).not.toBeNull();
});

test('a product with an "Any" variant opens the popover too, and Add carries the picked value', () => {
  const { onSelect, onAddEntry } = renderView([anySize]);
  openPopover();
  expect(onSelect).not.toHaveBeenCalled();
  pick('M');
  pick('White');
  add();
  expect(onAddEntry).toHaveBeenCalledTimes(1);
  const entry = onAddEntry.mock.calls[0][0];
  expect(entry.variant.id).toBe('105');
  expect(entry.picks).toEqual({ Size: 'M' });
});

test('loadCatalogueView reads only "inline" as inline; an unknown or missing value reads as drill', () => {
  const storage = (value: object) => ({ getItem: () => JSON.stringify(value) }) as unknown as Storage;
  expect(loadCatalogueView(storage({ variationsStyle: 'popover' })).variationsStyle).toBe('drill');
  expect(loadCatalogueView(storage({})).variationsStyle).toBe('drill');
  expect(loadCatalogueView(storage({ variationsStyle: 'inline' })).variationsStyle).toBe('inline');
});

test('on the till inline mode and Add put the variation in the cart', () => {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 600, height: 800, scale: 1, fontScale: 1 });
  render(<><SaleScreen storeSettings={noTaxSettings} connector={createWooCommerceConnector()} currency={stores[0].currency}
    products={[shirt]} storeName={stores[0].name} cashierName="Paul" cashierRef="2" status="ready" onSignOut={() => {}} /><PortalHost /></>);
  expect(cartTabCount()).toBe('New');
  openPopover();
  pick('S');
  pick('Black');
  add();
  expect(cartTabCount()).toBe('1');
  expect(popover()).toBeNull();
});

// #867: the searchable list is drawn inline in the popover, so it is a layer of its own for Escape.
const wideWindow = () => vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width: 1280, height: 800, scale: 1, fontScale: 1 });
const listField = () => screen.queryByTestId('variation-combobox-search');
// The search field takes the focus from the cashier's press; the key goes to whatever holds the focus.
const openList = () => { fireEvent.click(screen.getByTestId('variation-combobox-Colour')); listField()!.focus(); };
const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

test('Escape in the open variation list closes the list and keeps the popover and its picks; the next closes the popover', () => {
  wideWindow();
  const { onAddEntry } = renderView([shirtIn(colours)]);
  openPopover();
  pick('S');
  const picked = () => screen.getByTestId('variant-option-Size-S').getAttribute('aria-pressed');
  expect(picked()).toBe('true');
  openList();
  escape();
  expect(listField()).toBeNull();
  expect(popover()).not.toBeNull();
  expect(picked()).toBe('true');
  escape();
  expect(popover()).toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('in a category level three Escapes close the variation list, the popover and the level, one each', () => {
  wideWindow();
  view({ browseBy: 'categories', variationsStyle: 'inline' });
  const { onAddEntry } = renderView([shirtIn(colours)]);
  fireEvent.click(screen.getByTestId('browse-term-27'));
  openPopover();
  openList();
  escape();
  expect(listField()).toBeNull();
  expect(popover()).not.toBeNull();
  escape();
  expect(popover()).toBeNull();
  expect(screen.queryByTestId('browse-root')).toBeNull();
  // The anchored popover does not hand the focus back, so the third Escape needs it on a tile in the level again.
  screen.getByTestId('variable-product-tile-102').focus();
  escape();
  expect(screen.getByTestId('browse-root')).not.toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('with the variation list open one press outside closes the popover without adding', () => {
  wideWindow();
  const { onAddEntry } = renderView([shirtIn(colours)]);
  openPopover();
  openList();
  fireEvent.pointerDown(document.body, { pointerType: 'mouse' });
  expect(popover()).toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('after a pick from the variation list one Escape closes the popover', () => {
  wideWindow();
  const { onAddEntry } = renderView([shirtIn(colours)]);
  openPopover();
  openList();
  fireEvent.click(screen.getByTestId('variation-option-White'));
  expect(listField()).toBeNull();
  expect(screen.getByTestId('variation-combobox-Colour').textContent).toBe('White');
  escape();
  expect(popover()).toBeNull();
  expect(onAddEntry).not.toHaveBeenCalled();
});

test('with ten values Escape in the open select closes the select and keeps the popover', () => {
  wideWindow();
  renderView([shirtIn(colours.slice(0, 10))]);
  openPopover();
  fireEvent.click(screen.getByTestId('variation-select-Colour'));
  expect(screen.getByTestId('variation-option-White')).not.toBeNull();
  escape();
  expect(screen.queryByTestId('variation-option-White')).toBeNull();
  expect(popover()).not.toBeNull();
});
