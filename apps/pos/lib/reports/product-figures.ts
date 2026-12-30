import { minorUnitDigits, woocommerceTax } from '@tallyui/core';
import { roundMicrosToMinor, type DayRange, type PosOrder } from '@tallyui/pos';
import { inStoreRange } from './sales-room';

export type ProductFigure = { key: string; productId: string; name: string; quantity: number; amountMinor: number };

/**
 * What the customer paid for a line, tax and all, to the cent its receipt shows.
 * A WooCommerce sale stores every line without its tax, whatever the shop's prices hold and however the line was typed,
 * so the tax is added back rate by rate, rounded the store's way in the ORDER's price mode. That case copies
 * wooGrossMinor in @tallyui/pos src/receipt/woo-gross.ts, which the package does not export.
 * In any other sale (or a line kept without its 6-decimal net) an inclusive line's net already holds the tax, and an
 * exclusive line adds its rounded tax.
 */
export function lineGrossMinor(order: PosOrder, line: PosOrder['lines'][number]): number {
  const rounding = order.taxRounding;
  if (rounding?.granularity === 'woocommerce' && line.netMicros !== undefined) {
    const dp = minorUnitDigits(order.currency), factor = 10 ** dp;
    const tax = line.taxLines.reduce((sum, row) => sum + (rounding.roundAtSubtotal ? Number(row.taxMicros) / (factor * 1e6)
      : woocommerceTax.roundTaxTotal(Number(row.taxMicros) / (factor * 1e6), dp, order.pricesIncludeTax)), 0);
    return Math.round(woocommerceTax.roundHalfUp(Number(line.netMicros) / (factor * 1e6) + tax, dp) * factor);
  }
  const inclusive = line.taxInclusive ?? order.pricesIncludeTax;
  return inclusive ? line.netMinor : line.netMinor + roundMicrosToMinor(
    line.taxLines.reduce((sum, tax) => sum + BigInt(tax.taxMicros), BigInt(0)),
    rounding && 'mode' in rounding ? rounding.mode : undefined);
}

/** v2 reports/cards/aggregate.ts topProducts: tax-inclusive amounts and units; productId is kept for the Categories card. */
export function productFigures(orders: readonly PosOrder[], options: { currency: string; range: DayRange; zone?: string }): ProductFigure[] {
  const rows = new Map<string, ProductFigure>();
  for (const order of orders) {
    if (order.currency !== options.currency || !inStoreRange(new Date(order.createdAt), options.range, options.zone)) continue;
    for (const line of order.lines) {
      const key = line.variantId || line.productId || line.name || '';
      let row = rows.get(key);
      if (!row) {
        row = { key, productId: line.productId, name: line.name || '', quantity: 0, amountMinor: 0 };
        rows.set(key, row);
      }
      row.quantity += line.quantity;
      row.amountMinor += lineGrossMinor(order, line);
    }
  }
  return [...rows.values()].sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name));
}
