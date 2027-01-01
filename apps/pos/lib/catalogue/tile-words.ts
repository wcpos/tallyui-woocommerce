import type { Money, StockLevel } from '@tallyui/core';
import { roundMicrosToMinor, taxMicros } from '@tallyui/pos';
import { formatStoreMoney, plainMoney, type StoreMoney } from '../money/store-money';
import type { LineItem, TaxContext } from '@tallyui/pos';

/** What a tile needs from the till's tax settings; SaleScreen passes useTax()'s value. */
export type TileTax = Pick<TaxContext, 'getTaxRatePpm' | 'pricesIncludeTax'>;
export type TileStockMark = { kind: 'count'; value: number; label: string; low?: true } | { kind: 'backorder'; label: string };

// v2's tile-words.tsx money words in the store's format (store currency only); a currency formatMoney can't format reads as its plain amount.
export function formatTileMoney(money: Money, store?: StoreMoney): string {
  return formatStoreMoney(money, store) ?? plainMoney(money);
}

// v2's tile-words.tsx never marks a variable parent sold out.
export function isSoldOut(stock: StockLevel, isVariable: boolean): boolean {
  return !isVariable && stock.status === 'out_of_stock';
}

// v2's tile-words.tsx shows a remaining count or Backorder for simple products; a count at or below the
// low stock threshold is `low`. Without a threshold nothing is: the till does not have the store-wide default.
export function tileStockMark(stock: StockLevel, isVariable: boolean, lowStockAmount?: number | null): TileStockMark | null {
  if (isVariable) return null;
  const { quantity } = stock;
  if (typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0) {
    const low = typeof lowStockAmount === 'number' && quantity <= lowStockAmount;
    return { kind: 'count', value: quantity, label: `${quantity} left`, ...(low && { low }) };
  }
  return stock.status === 'backorder' ? { kind: 'backorder', label: 'Backorder' } : null;
}

// v2's tile-words.tsx tax words use the product's tax class rate.
export function tileTaxLine(price: Money, taxStatus: 'taxable' | 'none' | undefined, taxClass: string | undefined, tax: TileTax, store?: StoreMoney): string | null {
  if (taxStatus !== 'taxable') return null;
  const ratePpm = tax.getTaxRatePpm(taxClass);
  if (!(ratePpm > 0)) return null;
  const amount = roundMicrosToMinor(taxMicros(price.amount, ratePpm, tax.pricesIncludeTax));
  return `${tax.pricesIncludeTax ? 'incl.' : 'excl.'} ${formatTileMoney({ amount, currency: price.currency }, store)} tax`;
}

// v2's useProductCount sums quantities under the parent id, and v2's variation tile (variation-tile.tsx:177 InCartCount)
// counts that variation's lines, so a variation line also counts under its variantId. WooCommerce products and
// variations share one post-id space, so the two kinds of key cannot collide.
export function inCartCounts(lines: readonly Pick<LineItem, 'productId' | 'variantId' | 'quantity' | 'custom'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (line.custom) continue;
    counts.set(line.productId, (counts.get(line.productId) ?? 0) + line.quantity);
    if (line.variantId && line.variantId !== line.productId) counts.set(line.variantId, (counts.get(line.variantId) ?? 0) + line.quantity);
  }
  return counts;
}

/** One of the six tile tints, `bg-tile-tint-0` … `bg-tile-tint-5` (global.css). */
export type Tint = 0 | 1 | 2 | 3 | 4 | 5;

// v2's poster-tile/tint-of.ts: a number is its value modulo six; a string is the sum of its
// UTF-16 code units modulo six, so the same key always gets the same tint.
export function tintOf(key: number | string): Tint {
  let n = 0;
  if (typeof key === 'number') n = Number.isFinite(key) ? Math.trunc(key) : 0;
  else for (let i = 0; i < key.length; i += 1) n += key.charCodeAt(i);
  return (((n % 6) + 6) % 6) as Tint;
}

// v2 keys a picture-less tile by its first category id (a number in WooCommerce), else the product's name.
export function tileTint(categories: readonly { id: string }[], name: string): number {
  const first = categories[0]?.id;
  if (first === undefined) return tintOf(name);
  return tintOf(/^\d+$/.test(first) ? Number(first) : first);
}

// v2's pos_products.n_options copy ("{count} option" / "{count} options").
export function optionsLabel(count: number): string | null {
  if (count < 1) return null;
  return count === 1 ? '1 option' : `${count} options`;
}
