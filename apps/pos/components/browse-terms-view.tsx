// v2's browse stage pieces, flat (WCPOS monorepo `packages/core/src/screens/main/pos/products/browse/`):
// the term set as poster tiles (term-tile.tsx, term-grid.tsx) or as table rows (term-row.tsx,
// term-table.tsx), and the crumb above a level (packages/components/src/breadcrumb).
import { Fragment, useEffect, useRef } from 'react';
import type { JSX, ReactNode } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text, VStack } from '@tallyui/components';
import { productsLabel } from '../lib/catalogue/browse-terms';
import type { BrowseTerm } from '../lib/catalogue/browse-terms';
import { tileNameSize, tileWords, useCompactTiles } from '../lib/catalogue/tile-scale';
import { tintOf } from '../lib/catalogue/tile-words';
import type { CatalogueFilters, QuickFilter } from '../lib/catalogue/quick-filters';
import { useIsWide } from '../lib/layout/wide';
import { ChevronLeftIcon, ChevronRightIcon, FiltersIcon, FolderIcon, GridIcon } from './icons';
import { BAND, FAR, NEAR, STACK_CARD, TILE_TINTS } from './product-tile';

/** What a cashier can open from the term set: All products, one category or tag, or one shortcut (the quick filter as it
 *  was when opened, and the filter baseline it was applied over). */
export type BrowsePlace = { kind: 'all' } | { kind: 'term'; id: number; name: string }
  | { kind: 'shortcut'; quickFilter: QuickFilter; baseline: CatalogueFilters };
/** A saved quick filter at the root, with its conditions in words. */
export interface BrowseShortcut { quickFilter: QuickFilter; description: string }

export const ALL_PRODUCTS_LABEL = 'All products';

type Entry = { kind: 'all' } | ({ kind: 'term' } & BrowseTerm) | ({ kind: 'shortcut' } & BrowseShortcut);
interface RootEntries {
  terms: readonly BrowseTerm[]; onOpen(place: BrowsePlace): void;
  shortcuts?: readonly BrowseShortcut[]; onOpenShortcut?(quickFilter: QuickFilter): void;
}

const keyOf = (entry: Entry) => entry.kind === 'all' ? 'all' : entry.kind === 'term' ? `term-${entry.id}` : `shortcut-${entry.quickFilter.id}`;
const testIdOf = (entry: Entry) => entry.kind === 'all' ? 'browse-all-products' : `browse-${keyOf(entry)}`;
const labelOf = (entry: Entry | BrowsePlace) => entry.kind === 'all' ? ALL_PRODUCTS_LABEL : entry.kind === 'term' ? entry.name : entry.quickFilter.label;
const entriesOf = ({ terms, shortcuts = [] }: RootEntries): Entry[] => [{ kind: 'all' },
  ...terms.map(term => ({ kind: 'term' as const, ...term })), ...shortcuts.map(shortcut => ({ kind: 'shortcut' as const, ...shortcut }))];
function openEntry(entry: Entry, { onOpen, onOpenShortcut }: RootEntries): void {
  if (entry.kind === 'shortcut') onOpenShortcut?.(entry.quickFilter);
  else onOpen(entry.kind === 'all' ? entry : { kind: 'term', id: entry.id, name: entry.name });
}
// v2's term-tile.tsx: a shortcut is not a category, so it takes the filters glyph on the last tint.
const tintClassOf = (entry: Exclude<Entry, { kind: 'all' }>) => TILE_TINTS[entry.kind === 'term' ? tintOf(entry.id) : 5];
const markOf = (entry: Entry) => entry.kind === 'shortcut' ? FiltersIcon : FolderIcon;

/**
 * v2's TermTile face on ProductTile's shape: the square, the band under it and the words at the foot.
 * All products takes the accent fill and a grid glyph; a category its tint (`tintOf(id)`), a folder
 * mark, a bold name of two lines at most and its count under it (none for a count of 0, as v2's
 * `term.count > 0`). A tile that opens onto more is a stack, as v2 draws it. On a compact window the
 * name and its inset take v2's Compact step. `badge` sits at the top right, as v2's poster-tile `back`.
 */
function TermFace({ entry, compact, testID, badge }: { entry: Entry; compact: boolean; testID: string; badge?: ReactNode }): JSX.Element {
  const filled = entry.kind === 'all';
  const surface = filled ? 'bg-primary' : tintClassOf(entry);
  const Mark = markOf(entry);
  const ink = filled ? 'text-primary-foreground' : 'text-foreground';
  return <View className="relative">
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View className={STACK_CARD} style={FAR} />
      <View className={STACK_CARD} style={NEAR} />
    </View>
    <View className={`overflow-hidden rounded-lg border border-transparent ${surface}`}>
      <View className="aspect-square w-full" />
      <View style={BAND} />
      <View testID={`${testID}-words`} className={`${tileWords(compact)} pt-2`}>
        <Text testID={`${testID}-name`} className={`${tileNameSize(compact)} font-bold leading-tight ${ink}`} numberOfLines={2}>{labelOf(entry)}</Text>
        {entry.kind === 'term' && entry.count > 0 && <Text className="text-xs text-foreground/70">{productsLabel(entry.count)}</Text>}
        {entry.kind === 'shortcut' && entry.description !== '' && <Text className="text-foreground/70" numberOfLines={2}>{entry.description}</Text>}
      </View>
      <View pointerEvents="none" className="absolute left-2 top-2">
        {/* v2's bare mark on a filled or tinted tile (poster-tile/index.tsx:364 `bare={tint !== null || filled}`) is the
            Icon's `lg`, 20 px (mark.tsx:44, icon/index.tsx:30 `size-5`), the grid in the tile's ink, the folder muted. */}
        {filled ? <GridIcon testID={`${testID}-mark`} size={20} className={ink} /> : <Mark testID={`${testID}-mark`} size={20} className="text-foreground/70" />}
      </View>
      {badge}
    </View>
  </View>;
}

/** v2's TermTile: the face, and tapping it opens the term. */
function TermTile({ entry, compact, onPress }: { entry: Entry; compact: boolean; onPress(): void }): JSX.Element {
  const testID = testIdOf(entry);
  return <Pressable accessibilityRole="button" accessibilityLabel={labelOf(entry)} testID={testID} onPress={onPress}>
    <TermFace entry={entry} compact={compact} testID={testID} />
  </Pressable>;
}

/**
 * v2's ParentTermTile (term-tile.tsx, term-grid.tsx `renderSlot` index 0): the opened place's own tile in
 * slot 0 of its level, the face the root drew for it plus v2's back badge, a round chevron at the top right
 * (poster-tile `back`, a mark inside the tile, not a control of its own). The whole tile is the way back,
 * labelled v2's `common.back`. `count` is the term's count at the root; without it the face shows none.
 * `description` is a shortcut's.
 */
export function ParentTermTile({ place, count, description = '', onBack }: { place: BrowsePlace; count?: number; description?: string; onBack(): void }): JSX.Element {
  const compact = useCompactTiles();
  const entry: Entry = place.kind === 'all' ? place : place.kind === 'shortcut' ? { ...place, description } : { kind: 'term', id: place.id, name: place.name, count: count ?? 0 };
  return <Pressable accessibilityRole="button" accessibilityLabel="Back" testID="browse-parent-tile" onPress={onBack}>
    <TermFace entry={entry} compact={compact} testID="browse-parent-tile" badge={
      <View testID="browse-parent-back" className="absolute right-2 top-2 h-7 w-7 items-center justify-center rounded-full border border-border bg-card">
        <ChevronLeftIcon size={16} className="text-muted-foreground" />
      </View>} />
  </Pressable>;
}

// v2's term-row.tsx:17,19: the products table's image and actions column widths.
const IMAGE_CELL = { width: 68 };
const ACTIONS_CELL = { width: 60 };
// v2's PosterThumb `stacked` (poster-tile/thumb.tsx:36): the box keeps room for the far card it draws past.
const STACK_ROOM = { marginRight: FAR.top, marginBottom: FAR.top };

/**
 * v2's TermRow on a fine pointer (term-row.tsx:54-112 over list-row/index.tsx:55): a 44 row with its hairline
 * and no padding of its own, as the cells carry it (term-row.tsx:60-61): the 68 image cell's `px-3 py-1.5` round
 * a stacked 40 thumb (`size="sm"`, thumb.tsx:33) with a 20 bare mark (mark.tsx:44), the body's `px-3 py-1.5`,
 * the chevron centred in the 60 actions cell. 6 + 40 + 6 + 6 + 1 = 59 px, as v2's.
 */
function TermRow({ entry, onPress }: { entry: Entry; onPress(): void }): JSX.Element {
  const filled = entry.kind === 'all';
  const label = labelOf(entry);
  const testID = testIdOf(entry);
  const Mark = markOf(entry);
  const sub = entry.kind === 'term' ? entry.count > 0 && productsLabel(entry.count) : entry.kind === 'shortcut' && entry.description;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} testID={testID} onPress={onPress}
    className="min-h-11 flex-row items-center border-b border-border px-0 py-0 active:bg-accent web:hover:bg-accent">
    <View style={IMAGE_CELL} className="px-3 py-1.5">
      <View className="relative h-10 w-10" style={STACK_ROOM}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View className={STACK_CARD} style={FAR} />
          <View className={STACK_CARD} style={NEAR} />
        </View>
        <View className={`h-full w-full items-center justify-center overflow-hidden rounded-lg border border-transparent ${filled ? 'bg-primary' : tintClassOf(entry)}`}>
          {filled ? <GridIcon size={20} className="text-primary-foreground" /> : <Mark size={20} className="text-muted-foreground" />}
        </View>
      </View>
    </View>
    <View className="min-w-0 flex-1 gap-0.5 px-3 py-1.5">
      <Text className="font-bold" numberOfLines={1}>{label}</Text>
      {/* v2's `variant="help"` (text/ladder.ts:15), and no count for a count of 0 (term-row.tsx:45-49). */}
      {sub ? <Text className="text-xs text-muted-foreground" numberOfLines={1}>{sub}</Text> : null}
    </View>
    {/* v2's chevron at the Icon's default 18 (icon/index.tsx:27) in a row-sized target (term-row.tsx:66-76). */}
    <View style={ACTIONS_CELL} className="items-center">
      <View className="min-w-11 items-center"><ChevronRightIcon size={18} className="text-muted-foreground" /></View>
    </View>
  </Pressable>;
}

/** The term set at the root as the product grid lays it out: All products first, then the terms or the shortcuts, on the grid's columns. */
export function BrowseRootGrid({ numColumns, searchSlot, ...root }: RootEntries & { numColumns: number; searchSlot?: ReactNode }): JSX.Element {
  const compact = useCompactTiles();
  // v2's tile ground (data-table/surface.tsx:49-56 `TileGround`, lib/ground.ts:46-72 `tiles`): the tiles a gutter from
  // the column's edge, 12 in a window (`px-2` plus the cell's 4) and 16 on a phone (`px-3` plus 4); in a window the first
  // row stands right under the chip row's own 12 (TileGround's `-mt-1` over the cells' `p-1`), so a cell pads only below.
  const wide = useIsWide();
  const tiles = wide ? 'px-2' : 'px-3 py-1';
  return <VStack space="none" className="flex-1" testID="browse-root">
    {searchSlot && <View className="px-3 py-2">{searchSlot}</View>}
    <FlatList key={numColumns} testID="browse-root-tiles" data={entriesOf(root)} numColumns={numColumns} keyExtractor={keyOf} contentContainerClassName={tiles}
      renderItem={({ item }) => <View style={{ width: `${100 / numColumns}%` }} testID={`browse-root-cell-${keyOf(item)}`} className={wide ? 'px-1 pb-2' : 'p-1'}>
        <TermTile entry={item} compact={compact} onPress={() => openEntry(item, root)} />
      </View>} />
  </VStack>;
}

/**
 * The term set at the root as rows of the products table: All products first, then the terms or the shortcuts, on v2's table
 * card (term-table.tsx:58-72, data-table/surface.tsx:31-36): white, a hairline border, rounded, inset by the
 * page gutter (`mx-gutter`, the search slot's `px-3` here) in a window; edge to edge under a hairline on a phone.
 */
export function BrowseRootTable({ searchSlot, ...root }: RootEntries & { searchSlot?: ReactNode }): JSX.Element {
  const card = useIsWide() ? 'mx-3 mb-2 overflow-hidden rounded-lg border' : 'mb-2 border-t';
  return <VStack space="none" className="flex-1" testID="browse-root">
    {searchSlot && <View className="px-3 py-2">{searchSlot}</View>}
    <View testID="browse-root-card" className={`min-h-0 flex-1 border-border bg-card ${card}`}>
      <FlatList data={entriesOf(root)} keyExtractor={keyOf} renderItem={({ item }) => <TermRow entry={item} onPress={() => openEntry(item, root)} />} />
    </View>
  </VStack>;
}

// v2's useSourceLabel(source) for Browse by Categories: the crumb's root is the source.
export const CATEGORIES_LABEL = 'Categories';
export const TAGS_LABEL = 'Tags'; // v2 browse-stage.tsx:117-127, core.json:1332.
export const BRANDS_LABEL = 'Brands';
export const SHORTCUTS_LABEL = 'Shortcuts';
// v2's pos_products.products_crumb: the drill-in's default parent (drill-in.tsx).
export const PRODUCTS_LABEL = 'Products';

/**
 * v2's Breadcrumb over a level (browse-stage.tsx `crumb`, term-grid.tsx): the root, the source's label,
 * as a button, a chevron, then the place's name as plain text. With a drilled-in `product` (v2's DrillIn
 * crumb) the place becomes a parent too, the way back to its products, and the product's name ends the
 * row in bold. The last parent carries v2's back testID.
 */
export function BrowseCrumb({ place, onRoot, product, className = 'min-h-9', autoFocus, rootLabel = CATEGORIES_LABEL }: {
  place: BrowsePlace | null; onRoot(): void; product?: { name: string; onBack(): void }; className?: string; autoFocus?: boolean; rootLabel?: string;
}): JSX.Element {
  // v2's Breadcrumb autoFocus (breadcrumb/index.tsx:30-41): the back control takes focus once, on mount, never on a
  // change of parents, and without scrolling it into view.
  const backRef = useRef<View>(null);
  const focusOnMount = useRef(autoFocus);
  useEffect(() => {
    if (focusOnMount.current && Platform.OS === 'web') (backRef.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  }, []);
  const placeName = place === null ? null : labelOf(place);
  const parents = [
    ...place === null ? [] : [{ label: rootLabel, onPress: onRoot }],
    ...product ? [{ label: placeName ?? PRODUCTS_LABEL, onPress: product.onBack }] : [],
  ];
  return <View testID="products-breadcrumb" className={`flex-row flex-wrap items-center gap-1 ${className}`}>
    {parents.map(({ label, onPress }, index) => <Fragment key={label}>
      <Pressable role="button" accessibilityLabel={label} onPress={onPress} ref={index === parents.length - 1 ? backRef : undefined}
        testID={index === parents.length - 1 ? 'products-breadcrumb-back' : 'products-breadcrumb-root'}
        className="justify-center rounded-md px-2 py-1 web:hover:bg-muted active:bg-muted">
        <Text className="font-medium text-foreground">{label}</Text>
      </Pressable>
      <ChevronRightIcon size={12} className="text-muted-foreground" />
    </Fragment>)}
    <Text testID="products-breadcrumb-here" className={`shrink px-1 text-foreground ${product ? 'font-bold' : 'font-semibold'}`}>
      {product ? product.name : placeName}
    </Text>
  </View>;
}
