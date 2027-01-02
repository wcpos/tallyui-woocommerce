import type { ProductTraits, TraitContext } from '@tallyui/core';
import { catalogueEntries, retailCodeTwin } from '@tallyui/pos';
import type { CatalogueEntry } from '@tallyui/pos';
import { resolveStock } from '../products/resolve-stock';
import { entryStockDocs } from '../stock/stock-guard';

/** `searchFor`: the stored form of the code, set only when a product was found by the other form of the scanned UPC. */
export type CodeLookup<Doc> = { searchFor?: string } & (
  | { kind: 'entry'; entry: CatalogueEntry<Doc> }
  | { kind: 'product'; product: Doc }
  | { kind: 'several'; count: number }
  | { kind: 'none' });

export function lookupCode<Doc>(products: Doc[], traits: ProductTraits<Doc>, code: string, context?: TraitContext): CodeLookup<Doc> {
  const normalized = code.trim().toLowerCase();
  if (!normalized) return { kind: 'none' };
  const entries = catalogueEntries(products, traits, context);
  // v2's order (barcode-search.ts): a variable product's own barcode comes before another product's SKU with the same text.
  // The other form of a UPC (12 or 13 digits, as the scanner reads it) is compared with barcodes only, never with SKUs.
  for (const [field, wanted] of [['barcode', normalized], ['barcode', retailCodeTwin(normalized)], ['sku', normalized]] as const) {
    if (!wanted) continue;
    const carries = (stored: string | undefined) => stored?.trim().toLowerCase() === wanted;
    const form = wanted === normalized ? {} : { searchFor: wanted };
    const matches = entries.filter(entry => carries(entry.variant[field]));
    if (matches.length === 1) return { kind: 'entry', entry: matches[0], ...form };
    if (matches.length > 1) return { kind: 'several', count: matches.length, ...form };
    const parents = products.filter(product => traits.hasVariants(product)
      && carries(field === 'barcode' ? traits.getBarcode(product) : traits.getSku(product)));
    if (parents.length === 1) return { kind: 'product', product: parents[0], ...form };
    if (parents.length > 1) return { kind: 'several', count: parents.length, ...form };
  }
  return { kind: 'none' };
}

/** What a scanned code means for the cart, shared by the catalogue's and checkout's scan handlers (sale-screen.tsx). */
export type ScanOutcome<Doc> =
  | { kind: 'add'; entry: CatalogueEntry<Doc>; label: string }
  | { kind: 'out-of-stock'; label: string }
  | { kind: 'choose'; product: Doc; searchFor?: string }
  | { kind: 'several'; count: number; searchFor?: string }
  | { kind: 'none' };

export function scanOutcome<Doc>(products: Doc[], traits: ProductTraits<Doc>, code: string, context?: TraitContext, options?: { showOutOfStock?: boolean }): ScanOutcome<Doc> {
  const result = lookupCode(products, traits, code, context);
  if (result.kind === 'entry') {
    const { product, variant } = result.entry;
    const name = traits.getName(product);
    const label = variant.title ? `${name} · ${variant.title}` : name;
    const docs = entryStockDocs(result.entry);
    if (!options?.showOutOfStock && resolveStock(docs.variation ?? docs.product) === 'outofstock') return { kind: 'out-of-stock', label };
    return { kind: 'add', entry: result.entry, label };
  }
  if (result.kind === 'product') return { ...result, kind: 'choose' };
  return result;
}
