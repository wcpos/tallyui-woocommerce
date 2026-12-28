import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as ReactNative from 'react-native';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { PortalHost } from '@tallyui/primitives';
import { ProductsScreen } from '../components/products-screen';
import { classesOf } from './classes-of';
import products from './fixtures/products.json';
import variations from './fixtures/variations.json';

// v2's Products page in its default 'drill' style (WCPOS monorepo packages/core/src/screens/main/products/products.tsx,
// drill.test.tsx, components/product/attributes.tsx): the attribute links and "N variations ›" drill into the product.

const connector = createWooCommerceConnector();
const [espresso, coldBrew] = products;
// The T-Shirt's attributes as the connector syncs them, plus one that is not used for variations.
const attributes = [
  { id: 0, name: 'Size', position: 0, visible: true, variation: true, options: ['S', 'M'] },
  { id: 0, name: 'Colour', position: 1, visible: true, variation: true, options: ['Black', 'White'] },
  { id: 0, name: 'Fabric', position: 2, visible: true, variation: false, options: ['Cotton'] },
];
// 104 S/Black, 105 S/White, 106 M/Black; 105 is sold out here.
const docs = variations.documents.map(doc => ({ ...doc.payload, barcode: doc.payload.global_unique_id }))
  .map(doc => doc.id === 105 ? { ...doc, stock_quantity: 0 } : doc);
const shirt = { ...products[2], attributes, variation_docs: docs };
const catalogue = [espresso, coldBrew, shirt];

function setWidth(width: number) {
  vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
}

beforeEach(() => { setWidth(1000); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderScreen(items: any[] = catalogue) {
  return render(<ProductsScreen products={items} connector={connector} currency="USD" locale="en_US" onBack={vi.fn()} />,
    { wrapper: ({ children }) => <>{children}<PortalHost /></> });
}

const rowIds = (prefix = 'product-row-') => screen.queryAllByTestId(new RegExp(`^${prefix}\\d+$`))
  .map(el => Number(el.getAttribute('data-testid')!.slice(prefix.length)));
const text = (testID: string) => screen.getByTestId(testID).textContent;
const crumb = () => screen.queryByTestId('products-breadcrumb');

test('a variable product shows its variation attributes with the options as links, and "N variations" as a button with a chevron after it; a simple product neither', () => {
  renderScreen();
  expect(text(`product-attributes-${shirt.id}-Size`)).toBe('Size: S, M');
  expect(text(`product-attributes-${shirt.id}-Colour`)).toBe('Colour: Black, White');
  for (const option of ['S', 'M']) {
    expect(screen.getByTestId(`product-attribute-${shirt.id}-Size-${option}`).getAttribute('role')).toBe('link');
  }
  const button = screen.getByTestId('variable-product-expand');
  expect(button.getAttribute('role')).toBe('button');
  expect(text(`product-variations-${shirt.id}`)).toBe('6 variations');
  const label = screen.getByTestId(`product-variations-${shirt.id}`);
  const chevron = screen.getByTestId(`product-variations-chevron-${shirt.id}`);
  expect(button.contains(label) && button.contains(chevron)).toBe(true);
  expect(label.compareDocumentPosition(chevron) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const simple of [espresso, coldBrew]) {
    expect(screen.queryByTestId(`product-variations-${simple.id}`)).toBeNull();
    expect(screen.queryAllByTestId(new RegExp(`^product-attributes?-${simple.id}-`))).toHaveLength(0);
  }
  expect(screen.getAllByTestId('variable-product-expand')).toHaveLength(1);
});

test('a non-variation attribute is not drawn', () => {
  renderScreen();
  expect(screen.queryByTestId(`product-attributes-${shirt.id}-Fabric`)).toBeNull();
  expect(screen.queryByTestId(`product-attribute-${shirt.id}-Fabric-Cotton`)).toBeNull();
  expect(screen.queryByText(/Fabric/)).toBeNull();
});

test('"N variations" drills in: the crumb, the product\'s variations on their own card and no other product; the crumb\'s Products goes back to the full list', () => {
  renderScreen();
  expect(crumb()).toBeNull();
  expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]);
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(text('products-breadcrumb-back')).toBe('Products');
  expect(text('products-breadcrumb-here')).toBe('T-Shirt');
  const surface = screen.getByTestId('products-variations-surface');
  expect(screen.queryByTestId('products-table-surface')).toBeNull();
  expect(rowIds()).toEqual([104, 105, 106]);
  expect(rowIds().every(id => surface.contains(screen.getByTestId(`product-row-${id}`)))).toBe(true);
  // v2's ProductVariationName, then the variation's own price and stock; the head row is the table's labels.
  expect(text('product-variation-name-104')).toBe('S, Black');
  expect(text('product-variation-name-106')).toBe('M, Black');
  expect(text('product-price-106')).toBe('$25.00');
  expect(text('product-stock-quantity-104')).toBe('10');
  expect(text('product-stock-status-105')).toBe('Out of Stock');
  expect(within(surface).getAllByRole('columnheader').map(header => header.textContent))
    .toEqual(['', 'Product', 'Stock', 'Stock Status', 'Categories', 'Price', 'Regular Price', 'Sale Price']);
  // The variation rows centre their cells as the table's rows do.
  for (const id of ['image', 'name']) expect(classesOf(`product-cell-${id}-106`)).toEqual(['flex-1', 'justify-center']);
  // and keep the table's aligns: Price sits right, Stock Status centres.
  expect(classesOf('product-cell-price-106')).toEqual(['flex-1', 'justify-center', 'items-end']);
  expect(classesOf('product-cell-stock_status-106')).toEqual(['flex-1', 'justify-center', 'items-center']);
  expect(text('data-table-count')).toBe('Showing 3 of 6');
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  expect(crumb()).toBeNull();
  expect(screen.queryByTestId('products-variations-surface')).toBeNull();
  expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]);
  expect(text('data-table-count')).toBe('Showing 3 of 3');
});

test('an option drills in with only the variations that match it; its chip clears the match', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Colour-White`));
  expect(text('products-breadcrumb-here')).toBe('T-Shirt');
  expect(rowIds()).toEqual([105]);
  expect(text('variation-filter-Colour')).toBe('Colour: White');
  fireEvent.click(screen.getByTestId('variation-filter-remove-Colour'));
  expect(rowIds()).toEqual([104, 105, 106]);
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  // Reopened from another option, the drill starts afresh with that option.
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Size-M`));
  expect(rowIds()).toEqual([106]);
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Size-S`));
  expect(rowIds()).toEqual([104, 105]);
});

test('a variation that leaves the attribute open ("Any") matches every option of it', () => {
  const anyColour = { ...shirt, variation_docs: [...docs, { ...docs[0], id: 107, attributes: [{ name: 'Size', option: 'M' }] }] };
  renderScreen([anyColour]);
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Colour-White`));
  expect(rowIds()).toEqual([105, 107]);
});

test('the Stock Status chip applies to the variations while drilled', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.click(screen.getByTestId('filter-pill-stock_status'));
  fireEvent.click(screen.getByTestId('stock-status-option-outofstock'));
  expect(crumb()).not.toBeNull();
  expect(rowIds()).toEqual([105]);
});

test('a search change drops the drill, and clearing the search does not bring it back', async () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(crumb()).not.toBeNull();
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: 'shirt' } });
  await waitFor(() => expect(crumb()).toBeNull());
  expect(rowIds()).toEqual([shirt.id]);
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: '' } });
  await waitFor(() => expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]));
  expect(crumb()).toBeNull();
});

test('at phone width a variable product\'s row is the name, the SKU and "6 variations" alone, and it drills (v2 row.tsx:155-205)', () => {
  setWidth(400);
  renderScreen();
  expect(screen.queryByTestId(`product-attributes-${shirt.id}-Size`)).toBeNull();
  expect(screen.queryByTestId(`product-attribute-${shirt.id}-Size-M`)).toBeNull();
  expect(rowIds('products-row-')).toEqual([coldBrew.id, espresso.id, shirt.id]);
  expect(text(`product-variations-${shirt.id}`)).toBe('6 variations');
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(text('products-breadcrumb-here')).toBe('T-Shirt');
  expect(rowIds('products-row-')).toEqual([104, 105, 106]);
  expect(text('product-variation-name-105')).toBe('S, White');
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  expect(rowIds('products-row-')).toEqual([coldBrew.id, espresso.id, shirt.id]);
});

test('drilling in focuses the crumb\'s Products back control, once and without scrolling', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(document.activeElement!.getAttribute('data-testid')).toBe('products-breadcrumb-back');
  expect(document.activeElement!.getAttribute('aria-label')).toBe('Products');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

test('Escape on the focused crumb closes the drill and the product rows show again', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(crumb()).toBeNull();
  expect(screen.queryByTestId('products-variations-surface')).toBeNull();
  expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]);
});

test('Escape on a variation row closes the drill', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.keyDown(screen.getByTestId('product-row-104'), { key: 'Escape' });
  expect(crumb()).toBeNull();
  expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]);
});

test('Escape in the search input while drilled changes nothing', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.keyDown(screen.getByTestId('search-products'), { key: 'Escape' });
  expect(crumb()).not.toBeNull();
  expect(rowIds()).toEqual([104, 105, 106]);
});

test('a variation search seeds the drill and its search chip clears the seed', async () => {
  renderScreen();
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: 'MER-TEE-S' } });
  await waitFor(() => expect(rowIds()).toEqual([shirt.id]));
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(rowIds()).toEqual([104, 105]);
  expect(screen.getByTestId('products-variation-search').parentElement!.textContent).toBe('MER-TEE-S');
  expect(screen.getByTestId('products-variation-search').getAttribute('aria-label')).toBe('Clear search: MER-TEE-S');
  fireEvent.click(screen.getByTestId('products-variation-search'));
  expect(rowIds()).toEqual([104, 105, 106]);
  expect(screen.queryByTestId('products-variation-search')).toBeNull();
});

test('a parent name search opens every variation without a search chip', async () => {
  renderScreen();
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: 'shirt' } });
  await waitFor(() => expect(rowIds()).toEqual([shirt.id]));
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(rowIds()).toEqual([104, 105, 106]);
  expect(screen.queryByTestId('products-variation-search')).toBeNull();
});

test('an option drill is not seeded by a variation search', async () => {
  renderScreen();
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: 'MER-TEE-S' } });
  await waitFor(() => expect(rowIds()).toEqual([shirt.id]));
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Colour-Black`));
  expect(rowIds()).toEqual([104, 106]);
  expect(screen.queryByTestId('products-variation-search')).toBeNull();
});

test('"N variations" shows only variation chips, in position order above the rows', () => {
  renderScreen([{ ...shirt, attributes: [...attributes].reverse() }]);
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  const surface = screen.getByTestId('products-variations-surface');
  const strip = within(surface).getByTestId('products-variation-filters');
  expect(within(strip).getAllByTestId(/^variation-filter-/).map(el => el.textContent)).toEqual(['Size', 'Colour']);
  expect(strip.compareDocumentPosition(screen.getByTestId('products-variations-body')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('Size and Colour must both match, and removing Size leaves Colour on', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-S'));
  expect(rowIds()).toEqual([104, 105]);
  fireEvent.click(screen.getByTestId('variation-filter-Colour'));
  fireEvent.click(screen.getByTestId('variation-filter-Colour-option-Black'));
  expect(rowIds()).toEqual([104]);
  fireEvent.click(screen.getByTestId('variation-filter-remove-Size'));
  expect(rowIds()).toEqual([104, 106]);
  expect(text('variation-filter-Colour')).toBe('Colour: Black');
  expect(text('variation-filter-Size')).toBe('Size');
});

test('choosing M replaces S in the Size chip', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Size-S`));
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-M'));
  expect(rowIds()).toEqual([106]);
  expect(text('variation-filter-Size')).toBe('Size: M');
  fireEvent.click(screen.getByTestId('variation-filter-remove-Size'));
  expect(rowIds()).toEqual([104, 105, 106]);
});

test('M and White leave the strip above the empty result so Colour can be cleared', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-attribute-${shirt.id}-Size-M`));
  fireEvent.click(screen.getByTestId('variation-filter-Colour'));
  fireEvent.click(screen.getByTestId('variation-filter-Colour-option-White'));
  expect(rowIds()).toEqual([]);
  expect(screen.getByText('No variations found')).not.toBeNull();
  const strip = screen.getByTestId('products-variation-filters');
  fireEvent.click(within(strip).getByTestId('variation-filter-remove-Colour'));
  expect(rowIds()).toEqual([106]);
});

test('a variation without Colour stays visible for both Colour choices', () => {
  renderScreen([{ ...shirt, variation_docs: docs.map(doc => doc.id === 106
    ? { ...doc, attributes: doc.attributes.filter(attribute => attribute.name !== 'Colour') } : doc) }]);
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.click(screen.getByTestId('variation-filter-Colour'));
  fireEvent.click(screen.getByTestId('variation-filter-Colour-option-White'));
  expect(rowIds()).toEqual([105, 106]);
  fireEvent.click(screen.getByTestId('variation-filter-Colour'));
  fireEvent.click(screen.getByTestId('variation-filter-Colour-option-Black'));
  expect(rowIds()).toEqual([104, 106]);
});

test('the variation search comes first and clearing it shows all variations of the chosen Size', async () => {
  renderScreen();
  fireEvent.change(screen.getByTestId('search-products'), { target: { value: 'MER-TEE-S-BLK' } });
  await waitFor(() => expect(rowIds()).toEqual([shirt.id]));
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  const strip = screen.getByTestId('products-variation-filters');
  expect(strip.firstElementChild!.textContent).toBe('MER-TEE-S-BLK');
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-S'));
  expect(rowIds()).toEqual([104]);
  fireEvent.click(screen.getByTestId('products-variation-search'));
  expect(rowIds()).toEqual([104, 105]);
  expect(text('variation-filter-Size')).toBe('Size: S');
});

test('Stock Status and Size narrow the variations together', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.click(screen.getByTestId('filter-pill-stock_status'));
  fireEvent.click(screen.getByTestId('stock-status-option-instock'));
  expect(rowIds()).toEqual([104, 106]);
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-S'));
  expect(rowIds()).toEqual([104]);
});

test('going back and reopening the product starts with no attribute filter', () => {
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  fireEvent.click(screen.getByTestId('variation-filter-Size'));
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-M'));
  expect(rowIds()).toEqual([106]);
  fireEvent.click(screen.getByTestId('products-breadcrumb-back'));
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  expect(text('variation-filter-Size')).toBe('Size');
  expect(rowIds()).toEqual([104, 105, 106]);
});

test('changing a filter leaves focus off the crumb, and Escape on a chip goes back', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  renderScreen();
  fireEvent.click(screen.getByTestId(`product-variations-${shirt.id}`));
  const size = screen.getByTestId('variation-filter-Size');
  size.focus();
  fireEvent.click(size);
  fireEvent.click(screen.getByTestId('variation-filter-Size-option-M'));
  expect(rowIds()).toEqual([106]);
  expect(focus.mock.contexts.filter(el => el instanceof HTMLElement && el.getAttribute('data-testid') === 'products-breadcrumb-back')).toHaveLength(1);
  fireEvent.keyDown(screen.getByTestId('variation-filter-Size'), { key: 'Escape' });
  expect(crumb()).toBeNull();
  expect(rowIds()).toEqual([coldBrew.id, espresso.id, shirt.id]);
});
