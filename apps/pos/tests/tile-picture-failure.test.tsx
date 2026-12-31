import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { ConnectorProvider } from '@tallyui/core';
import { ProductTile, TILE_TINTS } from '../components/product-tile';
import { CATALOGUE_VIEW_DEFAULTS } from '../lib/catalogue/catalogue-view-state';
import { textPropsOf } from './classes-of';
import products from './fixtures/products.json';

// v2's tile-image.tsx:25-38: a picture that cannot be loaded gives the tile its fallback face.
// react-native-web loads a picture with `new window.Image()`, which jsdom never settles: this one fails on demand.
let loads: FakeImage[];
class FakeImage { src = ''; onload: (() => void) | null = null; onerror: (() => void) | null = null; constructor() { loads.push(this); } }
beforeEach(() => { loads = []; vi.stubGlobal('Image', FakeImage); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const connector = createWooCommerceConnector();
const [espresso, coldBrew] = products;
const tile = (doc: unknown) => <ConnectorProvider connector={connector} traitContext={{ currency: 'USD' }}>
  <ProductTile doc={doc} fields={CATALOGUE_VIEW_DEFAULTS.tileFields} />
</ConnectorProvider>;
const fail = () => act(() => { loads[loads.length - 1].onerror!(); });
const cardClasses = (id: number) => textPropsOf(screen.getByTestId(`tile-picture-${id}`).parentElement!.parentElement!).classes;
function expectPicture(id: number) {
  expect(screen.getByTestId(`tile-image-${id}`)).not.toBeNull();
  expect(screen.getByTestId(`tile-scrim-${id}`)).not.toBeNull();
  expect(screen.queryByTestId(`tile-initial-${id}`)).toBeNull();
  expect(cardClasses(id)).toEqual(expect.arrayContaining(['border-border', 'bg-card']));
}

test('a picture that fails leaves the tile as one without a picture', () => {
  render(tile(espresso));
  expect(loads.map(load => load.src)).toEqual([espresso.images[0].src]);
  fail();
  expect(screen.queryByTestId('tile-image-80')).toBeNull();
  expect(screen.queryByTestId('tile-scrim-80')).toBeNull();
  expect(screen.getByTestId('tile-initial-80').textContent).toBe('E');
  expect(cardClasses(80)).toContain('border-transparent');
  expect(cardClasses(80).filter(name => (TILE_TINTS as readonly string[]).includes(name))).toHaveLength(1);
});

test('another URL on the same product is tried again', () => {
  const view = render(tile(espresso));
  fail();
  view.rerender(tile({ ...espresso, name: 'Espresso' }));
  expect(screen.queryByTestId('tile-image-80')).toBeNull();
  view.rerender(tile({ ...espresso, images: [{ ...espresso.images[0], src: 'https://shop.example/new.png' }] }));
  expectPicture(80);
});

test('another product in the same tile does not carry the failure', () => {
  const view = render(tile(espresso));
  fail();
  view.rerender(tile(coldBrew));
  expectPicture(coldBrew.id);
});

test('a picture that did not fail stays, and a render does not load it again', () => {
  const view = render(tile(espresso));
  expectPicture(80);
  view.rerender(tile({ ...espresso }));
  expectPicture(80);
  expect(loads).toHaveLength(1);
});
