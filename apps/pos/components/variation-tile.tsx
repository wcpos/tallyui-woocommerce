// v2's drilled-in grid tiles (WCPOS monorepo `packages/core/src/screens/main/pos/products/tiles/variation-tile.tsx`,
// `option-chips.tsx`): the parent's own tile in the first slot with the back badge, then one tile per variation.
import type { JSX } from 'react';
import { Pressable, View } from 'react-native';
import { resolvePrice, useProductTraits, useTraitContext } from '@tallyui/core';
import { useStoreMoney } from '../lib/money/store-money';
import { Text } from '@tallyui/components';
import type { CatalogueEntry } from '@tallyui/pos';
import type { CatalogueTileFields } from '../lib/catalogue/catalogue-view-state';
import { formatTileMoney, tileStockMark, tileTaxLine } from '../lib/catalogue/tile-words';
import type { TileTax } from '../lib/catalogue/tile-words';
import { entryLowStock } from '../lib/stock/stock-guard';
import { ChevronLeftIcon } from './icons';
import { InCartBadge } from './in-cart-badge';
import { FACTS_ROW, ProductTile, TilePoster } from './product-tile';
import { StockPill } from './stock-pill';

/** v2's ParentTile: the tapped product's tile, its back badge (v2's CIRCLE) where its cart count was. The whole tile is the way back; the badge is a mark in it. */
export function ParentTile({ doc, fields, tax, onBack }: { doc: any; fields: CatalogueTileFields; tax?: TileTax; onBack(): void }): JSX.Element {
  return <Pressable testID="drill-back" accessibilityRole="button" accessibilityLabel="Back" onPress={onBack}>
    <ProductTile doc={doc} fields={fields} tax={tax} />
    <View className="absolute right-2 top-2 z-10 h-7 w-7 items-center justify-center rounded-full border border-border bg-card">
      <ChevronLeftIcon size={16} className="text-muted-foreground" />
    </View>
  </Pressable>;
}

/** What a variation's tile and its table cells both show: its name, its values as v2's OptionChips, its price. */
function useVariationParts(entry: CatalogueEntry<any>) {
  const traits = useProductTraits();
  const context = useTraitContext();
  const { product, variant } = entry;
  const id = variant.id;
  const options = Object.entries(variant.options ?? {});
  const chips = options.length > 0 ? options : variant.title ? [['title', variant.title] as const] : [];
  const name = traits.getName(product);
  return {
    id, name, out: variant.stock.status === 'out_of_stock', price: resolvePrice(variant.prices, context.currency),
    label: variant.title ? `${name} · ${variant.title}` : name,
    chips: chips.length > 0 && <View key="chips" className="flex-row flex-wrap gap-1">
      {chips.map(([group, value]) => <Text key={group} testID={`variation-chip-${id}-${group}`}
        className="rounded bg-muted px-1.5 py-px text-xs font-semibold" numberOfLines={1}>{value}</Text>)}
    </View>,
  };
}

/** The table's name cell. In the drill-in the parent's name sits small and muted above the chips (v2 cells/variation-name.tsx:48-53). */
export function VariationName({ entry, drilled }: { entry: CatalogueEntry<any>; drilled: boolean }): JSX.Element {
  const { id, name, chips } = useVariationParts(entry);
  if (!drilled) return <View className="pl-6">{chips}</View>;
  return <View testID={`variation-row-${id}`} className="gap-1">
    <Text testID="variation-parent-name" className="text-xs text-muted-foreground" numberOfLines={1}>{name}</Text>
    {chips}
  </View>;
}

/** v2's moneyRow (tiles/tile-words.tsx:74-104): Sold out, or the price in bold, then the struck regular price and the tax line; they wrap. */
export function VariationMoney({ entry, regular = true, tax, className = '' }: { entry: CatalogueEntry<any>; regular?: boolean; tax?: TileTax; className?: string }): JSX.Element | null {
  const { id, out, price } = useVariationParts(entry);
  const traits = useProductTraits();
  const storeMoney = useStoreMoney();
  if (out) return <Text testID={`variation-sold-out-${id}`} className="text-base font-bold">Sold out</Text>;
  if (!price) return null;
  const current = <Text testID={`variation-price-${id}`} className="text-base font-bold">{formatTileMoney(price.current, storeMoney)}</Text>;
  const was = regular ? price.was : undefined;
  const line = tax ? tileTaxLine(price.current, traits.getTaxStatus?.(entry.product, id), traits.getTaxClass?.(entry.product, id), tax, storeMoney) : null;
  if (!was && line === null) return current;
  return <View className={`flex-row flex-wrap items-baseline gap-x-1.5 ${className}`}>
    {current}
    {was && <Text testID={`variation-was-${id}`} className="text-xs text-muted-foreground line-through">{formatTileMoney(was, storeMoney)}</Text>}
    {line !== null && <Text testID={`variation-tax-${id}`} className="text-xs text-muted-foreground">{line}</Text>}
  </View>;
}

/**
 * v2's VariationTile: the parent's picture, then the words the cashier's tile fields turn on: the parent's name small
 * and muted with the variation's values as v2's OptionChips, its money, its SKU and barcode (never a category).
 * Sold out greys the picture. The tile is the add control, and keeps its accessible name whatever it shows.
 * Its corner is v2's InCartCount (variation-tile.tsx:177), the count of that variation's lines.
 * With Stock on, the parent tile's stock pill (v2's stockMark, variation-tile.tsx:150-157, 172-174).
 */
export function VariationTile({ entry, fields, tax, inCart = 0, onPress }: { entry: CatalogueEntry<any>; fields: CatalogueTileFields; tax?: TileTax; inCart?: number; onPress(): void }): JSX.Element {
  const { id, out, name, price, label, chips } = useVariationParts(entry);
  const { stock, sku, barcode } = entry.variant;
  const mark = fields.stock ? tileStockMark(stock, false, entryLowStock(entry)) : null;
  // The product tile's facts row, without its category.
  const facts = [
    fields.sku && sku && <Text key="sku" testID={`variation-sku-${id}`} className="text-xs" numberOfLines={1}><Text className="text-xs text-foreground/65">SKU </Text>{sku}</Text>,
    fields.barcode && barcode && <Text key="barcode" testID={`variation-barcode-${id}`} className="text-xs" numberOfLines={1}>{barcode}</Text>,
  ].filter(Boolean);
  const lines = [
    fields.name && <Text key="name" className="text-xs text-muted-foreground" numberOfLines={1}>{name}</Text>,
    fields.name && chips,
    (out ? fields.price || fields.stock : fields.price && price) && <VariationMoney key="money" entry={entry} regular={fields.on_sale} tax={fields.tax ? tax : undefined} />,
    facts.length > 0 && <View key="facts" testID={`variation-facts-${id}`} className={FACTS_ROW}>{facts}</View>,
  ].filter(Boolean);
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    testID={`variation-tile-${id}`} onPress={onPress}>
    <TilePoster doc={entry.product} testKey={`variation-${id}`} soldOut={out} lines={lines}>
      {mark && <View className="absolute left-2 top-2"><StockPill mark={mark} testID={`variation-tile-stock-${id}`} /></View>}
      <InCartBadge count={inCart} testID={`in-cart-variation-${id}`} className="absolute right-2 top-2 z-10" />
    </TilePoster>
  </Pressable>;
}
