import { useEffect, useMemo, useReducer, useState } from 'react';
import type { ComponentProps, JSX, ReactNode } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { ConnectorProvider, resolvePrice } from '@tallyui/core';
import type { TallyConnector } from '@tallyui/core';
import { Button, CameraScanButton, CameraScannerPanel, defaultProductColumns, ProductGrid, ProductTable, SearchInput, Text } from '@tallyui/components';
import type { ProductTableColumn } from '@tallyui/components';
import { catalogueEntries, resolveGridColumns, searchProducts, sortProducts } from '@tallyui/pos';
import type { CatalogueEntry, ProductSortValue } from '@tallyui/pos';
import { catalogueQuery, fieldShownByLevel, filtersBeyondShortcut, initialCatalogueQuery } from '../lib/catalogue/catalogue-query';
import { useCatalogueView } from '../lib/catalogue/catalogue-view-state';
import type { AppCatalogueViewState } from '../lib/catalogue/catalogue-view-state';
import { captureQuickFilter, catalogueFilterBaseline, catalogueSortValue, describeQuickFilter, isQuickFilterActive, matchesCatalogueFilters, quickFilterToQueryPatch, unshownLimits, useQuickFilters } from '../lib/catalogue/quick-filters';
import type { CapturedQuickFilter, QuickFilter, QuickFilterCondition } from '../lib/catalogue/quick-filters';
import { normalizeFilterBarOrder, useFilterBarOrder } from '../lib/catalogue/filter-bar-order';
import { useHiddenPills } from '../lib/catalogue/filter-bar-pills';
import type { BuiltInPillId } from '../lib/catalogue/filter-bar-pills';
import { optionsLabel, tileStockMark } from '../lib/catalogue/tile-words';
import type { TileTax } from '../lib/catalogue/tile-words';
import { needsAnyPick, variantMatchesStock } from '../lib/catalogue/variation-match';
import { useIsWide } from '../lib/layout/wide';
import { useFilterPrice } from '../lib/catalogue/filter-price';
import { useOnlineStatus } from '../lib/online/online-status';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { useStorageDegraded } from '../lib/storage-health';
import { useBoxScan } from '../lib/scan/use-box-scan';
import { useCameraScan } from '../lib/scan/use-camera-scan';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import type { ScanAnswer } from '../lib/scan/sale-scan';
import { useSearchChord } from '../lib/sale/use-search-chord';
import { SEARCH_DEBOUNCE_MS } from '../lib/search-term';
import { entryLowStock } from '../lib/stock/stock-guard';
import { toast } from '../lib/toast/toast';
import { type BrowseField, brandsLabel, browseTerms, categoriesLabel, filtersAtBaseline, productsInTerm, productsLabel, tagsLabel } from '../lib/catalogue/browse-terms';
import type { BrowsePlace } from './browse-terms-view';
import { BRANDS_LABEL, BrowseCrumb, BrowseRootGrid, BrowseRootTable, CATEGORIES_LABEL, ParentTermTile, SHORTCUTS_LABEL, TAGS_LABEL } from './browse-terms-view';
import { CatalogueDisplayOptions, CatalogueSettingsButton } from './catalogue-display-options';
import { activeConditionLabels, CatalogueFilterChips } from './catalogue-filter-chips';
import type { UnshownLimits } from './catalogue-filter-chips';
import { LockedNotice } from './locked-notice';
import type { TillLock } from '../lib/sale/till-lock';
import { DrawerSheet } from './drawer-content';
import { EmptyState } from './empty-state';
import { FilterBarDialog } from './filter-bar-dialog';
import { ChevronRightIcon } from './icons';
import { InCartAdd, InCartBadge } from './in-cart-badge';
import { InlineVariableTile } from './inline-variable-tile';
import { LevelBack } from './level-back';
import { foundVariations, ProductAttributes, variationsFoundFor } from './product-attributes';
import { ProductTile } from './product-tile';
import { ClearAllButton, QuickFilterChip, SaveAsButton } from './quick-filter-bar';
import type { QuickFilterMenu } from './quick-filter-bar';
import { RegisterBarShell } from './register-bar-shell';
import { StockPill } from './stock-pill';
import { StorageOutageBanner } from './storage-outage-banner';
import { SyncButton } from './table-surface';
import { ParentTile, VariationMoney, VariationName, VariationTile } from './variation-tile';
import { ViewModeToggle } from './view-mode-toggle';

// Slot 0 of a level's grid, the opened place's own tile: an id no product carries, for the grid's key.
const PARENT_SLOT_ID = 'browse-parent';

type VariationRowItem = { id: string; variationOf: string; entry: CatalogueEntry<any> };
const isVariationRow = (item: any): item is VariationRowItem => typeof item?.variationOf === 'string';
const variationRowItem = (variationOf: string, entry: CatalogueEntry<any>): VariationRowItem => ({ id: `variation-${entry.variant.id}`, variationOf, entry });

/** What a head of the drill-in's table sorts a variation by, for the columns a variation has a value of its own in. */
const VARIATION_SORT_VALUES: Record<string, (entry: CatalogueEntry<any>, currency: string) => ProductSortValue> = {
  name: ({ variant }) => Object.values(variant.options ?? {}).join(' ') || variant.title || undefined,
  price: ({ variant }, currency) => resolvePrice(variant.prices, currency)?.current.amount,
  stock: ({ variant }) => variant.stock.quantity,
  sku: ({ variant }) => variant.sku || undefined,
  barcode: ({ variant }) => variant.barcode || undefined,
};

export interface CatalogueViewProps {
  connector: TallyConnector;
  currency: string;
  products: any[];
  storeName: string;
  cashierName: string;
  cashierControl?: ReactNode;
  status: 'idle' | 'starting' | 'syncing' | 'ready' | 'error';
  notice?: { code: string; message?: string };
  onSelect?(doc: any): void;
  /** Adds one variation from the drill-in (v2's useAddVariation); without it a variable product calls onSelect. */
  onAddEntry?(entry: CatalogueEntry<any>): void;
  /** `typed`: the code was typed in the search box and Enter pressed, not scanned. */
  onScan?(code: string, typed?: boolean): ScanAnswer;
  /** The till's waiting line above the search row, while a cashier switch waits; its other messages are toasts. */
  message?: string;
  /** The till's register lock: v2's products-locked-notice under the chips, and the products dimmed while counting. */
  locked?: TillLock;
  onSignOut(): void;
  onOpenProducts?(): void;
  onOpenOrders?(): void;
  onOpenCoupons?(): void;
  onOpenCustomers?(): void;
  onOpenReports?(): void;
  onOpenHealth?(): void;
  /** The database health page (`/health/database`), for the storage-outage notice's View status. */
  onOpenDatabaseHealth?(): void;
  onOpenSettings?(): void;
  onOpenSupport?(): void;
  viewState?: AppCatalogueViewState;
  onViewStateChange?(next: AppCatalogueViewState): void;
  /** The till's tax, for the tiles' Tax field; without it the field shows nothing. */
  tax?: TileTax;
  /** The foot's left slot (v2 `pos/products/footer.tsx:53`, the Tax based on trigger); empty without it. */
  captionStart?: ReactNode;
  /** In-cart quantity by product id (SaleScreen's lines); without it no badge shows. */
  inCartCounts?: ReadonlyMap<string, number>;
  /** Re-runs the product sync for the footer's Sync button (v2 `sync-button.tsx`); without it no button shows. */
  onSync?(): Promise<void>;
  /** Clears and re-downloads the products for the Sync button's long-press menu (v2 `sync-button.tsx`); without it, no menu. */
  onClearAndSync?(): Promise<void>;
  /** SaleScreen draws the PosBar itself, over the cart column (v2 cart/index.tsx RegisterBar) or over both phone
   *  panes, so the catalogue leaves its own out and starts with its search row. */
  hideBar?: boolean;
  /** Alt+F focuses the search (v2 `pos.search.focus`); SaleScreen turns it off off the till or at checkout. Default on. */
  searchChord?: boolean;
  /** Shows the pane the search sits in before Alt+F focuses it (the phone till's Products tab). */
  onRevealSearch?(): void;
  /** The catalogue claims the wedge only while this is not false: the till route shows (v2 use-barcode.ts:115-117
   *  "The POS section owns scans", isActive: inPos), so a remount under a pushed screen cannot take scans back. */
  scanActive?: boolean;
  /** Whether products and cart stand side by side; going to false, the phone tabs, closes the camera scanner. */
  twoPane?: boolean;
}

export type PosBarProps = Pick<CatalogueViewProps, 'storeName' | 'cashierName' | 'cashierControl' | 'onSignOut'
  | 'onOpenProducts' | 'onOpenOrders' | 'onOpenCoupons' | 'onOpenCustomers' | 'onOpenReports' | 'onOpenHealth' | 'onOpenSettings' | 'onOpenSupport'>;

/** The till's top bar and the drawer its menu button opens: the bar owns the drawer's open state. */
export function PosBar({ storeName, cashierName, cashierControl, onSignOut,
  onOpenProducts, onOpenOrders, onOpenCoupons, onOpenCustomers, onOpenReports, onOpenHealth, onOpenSettings, onOpenSupport }: PosBarProps): JSX.Element {
  const areas = { onOpenProducts, onOpenOrders, onOpenCoupons, onOpenCustomers, onOpenReports, onOpenHealth, onOpenSettings, onOpenSupport };
  const [drawerOpen, setDrawerOpen] = useState(false);
  return <>
    <RegisterBarShell storeName={storeName} onOpenMenu={() => setDrawerOpen(true)}
      avatar={<>
        {cashierControl ?? <Text>{`Cashier: ${cashierName}`}</Text>}
        {cashierControl == null && <Button onPress={onSignOut}><Text>Sign out</Text></Button>}
      </>} />
    <DrawerSheet open={drawerOpen} onOpenChange={setDrawerOpen} {...areas} />
  </>;
}

export function CatalogueView({
  onOpenDatabaseHealth,
  connector, currency, products, storeName, cashierName, cashierControl, status, notice, onSignOut, onOpenProducts, onOpenOrders, onOpenCoupons, onOpenCustomers, onOpenReports, onOpenHealth, onOpenSettings, onOpenSupport, onSelect, onAddEntry, onScan, message, locked = null,
  viewState: controlledViewState, onViewStateChange,
  tax, captionStart, inCartCounts, onSync, onClearAndSync, hideBar, searchChord, onRevealSearch, scanActive, twoPane,
}: CatalogueViewProps): JSX.Element {
  const [quickFilters, setQuickFilters] = useQuickFilters();
  const [savedBarOrder, setBarOrder] = useFilterBarOrder();
  const barOrder = normalizeFilterBarOrder(savedBarOrder, quickFilters.map(qf => qf.id));
  const [hiddenPills, setHiddenPills] = useHiddenPills();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [captured, setCaptured] = useState<CapturedQuickFilter | null>(null);
  const [barStart, setBarStart] = useState<ComponentProps<typeof FilterBarDialog>['start']>(null);
  // v2's chip menu (filter-bar.tsx:205-249): Edit and Customise open the filter bar, Remove only asks to confirm.
  const chipMenu: QuickFilterMenu = {
    onEdit: quickFilter => { setBarStart({ mode: 'edit', quickFilter }); setFilterBarOpen(true); },
    onCustomise: () => setFilterBarOpen(true),
    onRemove: quickFilter => setBarStart({ mode: 'delete', quickFilter }),
  };
  function scan(code: string, typed?: boolean) {
    const result = onScan?.(code, typed);
    if (result === 'clear') dispatch({ type: 'search', term: '' });
    else if (result === 'search') dispatch({ type: 'search', term: code });
    else if (typeof result === 'object') dispatch({ type: 'search', term: result.search });
  }
  const boxScan = useBoxScan();
  const ownsScan = useWedgeScanner(scan, Boolean(onScan) && scanActive !== false);
  // v2 pos/products/index.tsx:331: the inline camera scanner; its decodes take the wedge's scan path.
  const [scannerOpen, setScannerOpen] = useState(false);
  // #907: this pane outlives the change to tabs, where the Cart tab may hide it: the camera must not scan on behind it.
  useEffect(() => { if (twoPane === false) setScannerOpen(false); }, [twoPane]);
  const camera = useCameraScan(scan, ownsScan);
  // v2 products/index.tsx:203-216: a hidden phone pane is shown first, and the input focuses once it is. TallyUI's
  // SearchInput types no ref, so the web-only chord finds its input by testID.
  useSearchChord(() => {
    onRevealSearch?.();
    setTimeout(() => document.querySelector<HTMLElement>('[data-testid="catalogue-search"]')?.focus(), 0);
  }, searchChord !== false);
  const [ownViewState, setOwnViewState] = useCatalogueView();
  const viewState = controlledViewState ?? ownViewState;
  const expandRows = viewState.variationsStyle === 'inline' && viewState.view === 'table';
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const setViewState = onViewStateChange ?? setOwnViewState;
  const [query, dispatch] = useReducer(catalogueQuery, viewState.showOutOfStock,
    showOutOfStock => initialCatalogueQuery(catalogueFilterBaseline(showOutOfStock)));
  const { draft, term, filters, sortOverride, place } = query;
  useEffect(() => {
    if (draft === term) return;
    const timer = setTimeout(() => dispatch({ type: 'search', term: draft }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, term]);
  const baseline = useMemo(() => catalogueFilterBaseline(viewState.showOutOfStock), [viewState.showOutOfStock]);
  // As v2: the stock filter rebases only when the setting moves, and a sort set in the sheet replaces a quick filter's.
  function changeViewState(next: AppCatalogueViewState) {
    if (next.showOutOfStock !== viewState.showOutOfStock) dispatch({ type: 'stockSettingChanged', showOutOfStock: next.showOutOfStock });
    if (next.sort !== viewState.sort) dispatch({ type: 'sortSettingChanged' });
    setViewState(next);
  }
  const sort = sortOverride ?? viewState.sort;
  const { width } = useWindowDimensions();
  // As v2 at every width: the Tile Size setting is the column count, for category and product tiles alike
  // (v2 tiles/tile-grid.tsx `useGridColumns` reads `gridColumns` with no width rule; default 4, initial-settings.json).
  const numColumns = resolveGridColumns(viewState.gridColumns, width);
  const searching = Boolean(term.trim());
  // Browse by the selected source, flat. v2 keeps a path of levels projected into the query (use-browse-path.ts,
  // browse-stage.tsx); with no hierarchy here one open place is enough: null is the root. The place
  // drops when Browse by changes (React's "previous render" pattern, so a change from anywhere drops it), and on a
  // search or a quick filter that is not about it (catalogueQuery); a pill or Clear filters stay inside it.
  const [browsedBy, setBrowsedBy] = useState(viewState.browseBy);
  if (browsedBy !== viewState.browseBy) { setBrowsedBy(viewState.browseBy); dispatch({ type: 'browseByChanged' }); }
  // The term field of the source; Browse by Shortcuts has none, so no chip folds under it.
  const field: BrowseField | null = viewState.browseBy === 'all' || viewState.browseBy === 'shortcuts' ? null : viewState.browseBy;
  const browsing = viewState.browseBy !== 'all';
  // An open shortcut is read from the saved quick filters, so a rename shows in its level.
  const level = useMemo(() => !browsing ? null : place?.kind !== 'shortcut' ? place
    : { ...place, quickFilter: quickFilters.find(qf => qf.id === place.quickFilter.id) ?? place.quickFilter }, [browsing, place, quickFilters]);
  const shortcut = level?.kind === 'shortcut' ? level : null;
  const placeField = level === null ? undefined : field ?? undefined;
  const crumbField = fieldShownByLevel(level, placeField, filters);
  // The terms count what the baseline lets through: with out-of-stock hidden, only in-stock products.
  const baselineProducts = useMemo(() => products.filter(doc => matchesCatalogueFilters(doc, baseline)), [products, baseline]);
  const terms = useMemo(() => field === null ? [] : browseTerms(baselineProducts, field), [baselineProducts, field]);
  const levelProducts = useMemo(() => {
    if (level?.kind === 'term') return productsInTerm(products, field!, level.id);
    if (level?.kind !== 'shortcut') return products;
    // What the shortcut matches over the baseline, until the cashier's own Stock chip replaces the baseline's.
    const own = quickFilterToQueryPatch(level.quickFilter);
    const over = filters.stock_status === level.baseline.stock_status ? level.baseline : {};
    const matching = products.filter(doc => matchesCatalogueFilters(doc, { ...over, ...own.filters }));
    return own.search.trim() ? searchProducts(matching, own.search, connector.traits.product) : matching;
  }, [products, field, level, filters.stock_status, connector.traits.product]);
  const items = useMemo(() => {
    const matching = levelProducts.filter(doc => matchesCatalogueFilters(doc, filters));
    const searched = searching ? searchProducts(matching, term, connector.traits.product) : matching;
    return sortProducts([...searched], sort, (doc, field) => catalogueSortValue(doc, field, connector.traits.product, { currency }));
  }, [levelProducts, filters, term, searching, connector.traits.product, currency, sort]);
  // v2's DrillIn in the dealt grid (drill-in.tsx, variations-grid.tsx): a tapped variable product opens its
  // variations in place of the products, under a crumb that ends in its name. It holds only while the search,
  // the filters, the place and the view stay as they were when it opened (React's "previous render" pattern).
  const traits = connector.traits.product;
  const [drill, setDrill] = useState<{ id: string; from: readonly unknown[] } | null>(null);
  const drillFrom = [term, filters, place, viewState.browseBy, viewState.view];
  const drillHolds = drill !== null && drill.from.every((value, index) => value === drillFrom[index]);
  if (drill !== null && !drillHolds) setDrill(null);
  const drilled = drillHolds ? products.find(doc => traits.getId(doc) === drill.id) : undefined;
  // v2 hands the pane the stock filter: with In Stock on, an out-of-stock variation is left out.
  const drillEntries = useMemo(() => drilled
    ? catalogueEntries([drilled], traits, { currency }).filter(entry => variantMatchesStock(entry.variant, filters.stock_status))
    : [], [drilled, traits, currency, filters.stock_status]);
  // A tap, on a tile or a table row (v2's default `variationsStyle: 'drill'`), drills in when there are variations
  // to choose between and none of them waits on an "Any" pick; anything else keeps onSelect's path (VariantChooser).
  function drillable(doc: any): boolean {
    try {
      const entries = onAddEntry && traits.hasVariants(doc) ? catalogueEntries([doc], traits, { currency }) : [];
      return entries.length > 1 && !needsAnyPick(traits.getVariantOptions?.(doc) ?? [], entries.map(entry => entry.variant));
    } catch { return false; /* onSelect reports what it cannot sell */ }
  }
  // v2's `variationsStyle: 'inline'` in grid view: the tile opens a popover picker, "Any" variants included, since
  // the picker carries their picks. The entries pass the same stock filter as drillEntries.
  function inlineEntries(doc: any): CatalogueEntry<any>[] {
    try {
      if (!onAddEntry || viewState.variationsStyle !== 'inline' || viewState.view !== 'grid' || !traits.hasVariants(doc)) return [];
      if ((traits.getVariantOptions?.(doc) ?? []).length < 1) return [];
      return catalogueEntries([doc], traits, { currency }).filter(entry => variantMatchesStock(entry.variant, filters.stock_status));
    } catch { return []; /* onSelect reports what it cannot sell */ }
  }
  function tap(doc: any) {
    if (expandable(doc)) toggleRow(traits.getId(doc));
    else if (drillable(doc)) setDrill({ id: traits.getId(doc), from: drillFrom });
    else onSelect?.(doc);
  }
  const expandable = (doc: any) => expandRows && drillable(doc);
  function toggleRow(id: string, open?: boolean) {
    const next = new Set(expanded);
    if (open ?? !expanded.has(id)) next.add(id); else next.delete(id);
    setExpanded(next);
  }
  const tableItems = !expandRows ? items : items.flatMap(doc => {
    const id = traits.getId(doc);
    return expanded.has(id) && expandable(doc) ? [doc, ...foundVariations(catalogueEntries([doc], traits, { currency }), term, entry => entry.variant)
      .filter(entry => variantMatchesStock(entry.variant, filters.stock_status))
      .map(entry => variationRowItem(id, entry))] : [doc];
  });
  function optionCount(doc: any): number {
    try { return traits.hasVariants(doc) ? catalogueEntries([doc], traits, { currency }).length : 0; } catch { return 0; }
  }
  // v2's variable-product-row.tsx: a trailing chevron drills in, as the row press does.
  const drillChevron = (doc: any) => !expandable(doc) && drillable(doc) ? <Pressable testID={`variable-product-drill-${traits.getId(doc)}`} accessibilityRole="button"
    accessibilityLabel={traits.getName(doc)} className="min-h-11 min-w-11 items-center justify-center" onPress={() => tap(doc)}>
    <ChevronRightIcon size={20} className="text-muted-foreground" />
  </Pressable> : null;
  // The drill-in's table takes the same columns as v2's pane (variations-pane.tsx): no categories, the name headed
  // Option, heads that sort by the variation's own values.
  // Not memoised: the cells close over tap, whose drill records this render's search, filters and view.
  const columns = (() => {
    const byId = new Map(defaultProductColumns(connector.traits.product, { currency }).map(column => [column.id, column]));
    const visible: ProductTableColumn[] = viewState.columns.filter(c => c.visible && !(drilled && c.id === 'category')).flatMap(c => {
      const column = byId.get(c.id);
      if (column?.id !== 'name') return column ? [column] : [];
      // v2's name cell (cells/name.tsx): a variable product's option count, muted, under its name.
      return [{ ...column, render: (doc: any) => {
        const id = traits.getId(doc);
        if (expandable(doc)) return <View>{column.render(doc)}<ProductAttributes id={doc.id} attributes={doc.attributes} count={optionCount(doc)}
          found={searching ? { count: variationsFoundFor(traits.getVariants?.(doc) ?? [], term), term: term.trim() } : undefined}
          expanded={expanded.has(id)} onDrill={match => toggleRow(id, match ? true : undefined)} /></View>;
        const n = optionCount(doc);
        return n < 1 ? column.render(doc) : <View>{column.render(doc)}
          <Text testID={`product-options-${traits.getId(doc)}`} className="text-sm text-muted-foreground">{optionsLabel(n)}</Text>
        </View>;
      } }];
    });
    // Reserve 24 px of padding, a 24 px badge and a 44 px chevron so the last data column takes the resize.
    if (inCartCounts) visible.push({ id: 'in_cart', header: '', width: 92, render: doc => {
      const id = connector.traits.product.getId(doc);
      const badge = <InCartBadge count={inCartCounts.get(id) ?? 0} testID={`in-cart-row-${id}`} />;
      const chevron = drillChevron(doc);
      // v2's product-row.tsx:55-68: the trailing add control uses the row's add path.
      if (!chevron && !expandable(doc) && (onSelect || onAddEntry)) return <InCartAdd count={inCartCounts.get(id) ?? 0} testID={`in-cart-row-${id}`}
        pressTestID={`in-cart-press-row-${id}`} addTestID={`add-to-cart-row-${id}`} onAdd={() => tap(doc)} />;
      return chevron ? <View className="flex-row items-center justify-end">{badge}{chevron}</View> : badge;
    } });
    // Without onAddEntry nothing drills, so the column would stay empty.
    // Reserve 24 px of padding and a 44 px chevron even when a data column widens.
    else if (onAddEntry && !drilled) visible.push({ id: 'drill', header: '', width: 68, render: drillChevron });
    const ownHead = ({ id, header }: ProductTableColumn) => {
      const valueOf = VARIATION_SORT_VALUES[id];
      return { header: id === 'name' ? 'Option' : header, sortValue: valueOf && ((item: VariationRowItem) => valueOf(item.entry, currency)) };
    };
    return visible.map(column => ({ ...column, ...(drilled && ownHead(column)), render: (item: any) => {
      if (!isVariationRow(item)) return column.render(item);
      if (column.id === 'name') return <VariationName entry={item.entry} drilled={drilled !== undefined} />;
      if (column.id === 'price') return <VariationMoney entry={item.entry} className="justify-end" />;
      // v2's variationRenderCell (index.tsx:494) reuses simple-product cells, including cells/stock-quantity.tsx.
      const id = item.entry.variant.id;
      if (column.id === 'sku') return <Text className="text-xs text-muted-foreground" testID={`variation-row-sku-${id}`}>{item.entry.variant.sku ?? ''}</Text>;
      if (column.id === 'barcode') return <Text testID={`variation-row-barcode-${id}`}>{item.entry.variant.barcode ?? ''}</Text>;
      if (column.id === 'stock') {
        const mark = tileStockMark(item.entry.variant.stock, false, entryLowStock(item.entry));
        return mark ? <StockPill mark={mark} testID={`variation-row-stock-${id}`} /> : null;
      }
      if (column.id === 'in_cart') return <InCartAdd count={inCartCounts!.get(item.entry.variant.id) ?? 0}
        testID={`in-cart-variation-row-${item.entry.variant.id}`} pressTestID={`in-cart-press-variation-row-${item.entry.variant.id}`}
        addTestID={`add-to-cart-variation-row-${item.entry.variant.id}`} onAdd={() => onAddEntry?.(item.entry)} />;
      return null;
    } }));
  })();
  const queryState = { filters, search: term, sort };
  // An open shortcut's own values are the place's, not conditions the cashier set.
  const beyond = shortcut ? filtersBeyondShortcut(filters, shortcut) : filters;
  // v2's `active` (filter-bar.tsx:495-503): set filters that differ from the baseline; an open level's place is not one.
  const filtersOn = Object.entries(beyond).filter(([key, value]) => key !== crumbField && (Array.isArray(value)
    ? value.length > 0 : value !== undefined && value !== null) && JSON.stringify(value) !== JSON.stringify(baseline[key as keyof typeof baseline])).length;
  const isActive = (qf: QuickFilter) => isQuickFilterActive(qf, queryState, viewState.sort, baseline);
  const formatPrice = useFilterPrice(currency);
  // What the row has to show beyond v2's chips; the empty state's sentence names the same limits.
  const limits: UnshownLimits = {
    keys: unshownLimits({ filters: beyond, baseline, hidden: hiddenPills, placeField: crumbField, lit: quickFilters.filter(isActive) }), baseline,
    describe: key => describe({ id: key, type: 'quick', label: '', conditions: [{ field: key, value: filters[key] } as QuickFilterCondition] }),
  };
  // Dropped as soon as it stops matching, so a pressed quick filter that matches again later does not count as pressed.
  if (query.appliedId !== undefined && !quickFilters.some(qf => qf.id === query.appliedId && isActive(qf))) dispatch({ type: 'pressedStopped' });
  // Like v2, a press replaces the whole filter state, and pressing the active button restores the baseline.
  function pressQuickFilter(qf: QuickFilter) {
    if (isActive(qf)) {
      dispatch({ type: 'clearQuickFilter', baseline });
    } else {
      dispatch({ type: 'applyQuickFilter', quickFilter: qf, baseline, placeField });
    }
  }
  // Reconcile the query only when a saved quick filter disappears or its conditions or sort change.
  function changeQuickFilters(next: QuickFilter[]) {
    const goneIds = quickFilters.filter(qf => {
      const saved = next.find(item => item.id === qf.id);
      return !saved || JSON.stringify([saved.conditions, saved.sort]) !== JSON.stringify([qf.conditions, qf.sort]);
    }).map(qf => qf.id);
    if (goneIds.length) dispatch({
      type: 'quickFilterGone', previous: quickFilters, saved: next, goneIds, baseline, baselineSort: viewState.sort, hiddenPills, placeField,
    });
    setQuickFilters(next);
  }
  // v2's showPill (use-filter-bar-commands.ts); a pill switched off also puts its filter back to the baseline, so
  // nothing the bar no longer shows keeps narrowing the products.
  function showPill(id: BuiltInPillId, show: boolean) {
    setHiddenPills(show ? hiddenPills.filter(hidden => hidden !== id) : [...hiddenPills.filter(hidden => hidden !== id), id]);
    if (show || JSON.stringify(filters[id]) === JSON.stringify(baseline[id])) return;
    const next = { ...filters, [id]: baseline[id] };
    if (baseline[id] === undefined) delete next[id];
    dispatch({ type: 'filter', filters: next });
  }
  // v2's PageBar: the search fills the row, the view toggle and Product settings sit beside it, the chips below.
  // In a window v2's bar row sits the page gutter under the column's top (page-bar/index.tsx:86 `ground.pt`) and
  // its ChipRow pads the gutter all round (chip-row/index.tsx:29 `useGround().p`, ground.ts:46-58): 12 px over the
  // search, between it and the chips, and under the chips. The window head pads 8 above and below, so this
  // adds 4 to each. A phone keeps its own spacing (the phone head below).
  const wide = useIsWide();
  const online = useOnlineStatus().status;
  const storageDegraded = useStorageDegraded(useCatalogue().catalogue?.db);
  // v2 camera-scanner-panel.tsx:165-173 readinessMessage (core.json camera_scan_storage_unavailable / camera_scan_offline /
  // _engine_not_ready): storage loss outranks the rest, as in v2; offline outranks a catalogue still starting or syncing.
  const readiness = storageDegraded ? 'Local database unavailable — reload the app to restore scanning.'
    : online === 'offline' ? 'Offline — only products already on this device will scan.'
    : status === 'starting' || status === 'syncing' ? 'Sync is still starting — some products may not be found yet.' : undefined;
  const searchSlot = <View testID="catalogue-search-slot" className={wide ? 'gap-3 pt-1 pb-1' : 'gap-2'}>
    <View className="flex-row items-center gap-2">
      {/* h-11 matches both v2's control height `h-ctl`, 44 px (monorepo apps/main/global.css:40), and TallyUI's default. */}
      <SearchInput testID="catalogue-search" className="h-11 flex-1" value={draft} onChangeText={text => dispatch({ type: 'draft', draft: text })} placeholder="Search products"
        onKeyPress={boxScan.onKeyPress}
        onSubmitEditing={() => { const code = draft.trim(); if (code && onScan) scan(code, !boxScan.scanned(draft)); }} />
      {/* v2 index.tsx:578-581: the camera button sits after the search, before the view toggle. */}
      {onScan ? <CameraScanButton open={scannerOpen} onPress={() => setScannerOpen(open => !open)} /> : null}
      <ViewModeToggle view={viewState.view} onChange={view => setViewState({ ...viewState, view })} />
      <CatalogueSettingsButton onPress={() => setSettingsOpen(true)} />
    </View>
    {/* v2's ChipRow: one horizontal scroller at every width, chips only; the filter bar opens from Product settings. */}
    <ScrollView testID="catalogue-chip-row" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      contentContainerClassName="items-center gap-2">
      {/* v2 folds the place's own pill while a browse level is open (filter-bar.tsx:505, `place={browsePlace}` from
          index.tsx:599): the source's field, for a term and All products alike, and for a product drilled
          inside the level. A product drilled from no level only dims it (filter-bar.tsx:508). */}
      <CatalogueFilterChips products={products} filters={filters} onChange={next => dispatch({ type: 'filter', filters: next })} dimmed={drilled !== undefined}
        placeField={crumbField} hidden={hiddenPills} limits={limits}
        order={barOrder} renderOther={id => {
          const qf = quickFilters.find(qf => qf.id === id);
          return qf ? <QuickFilterChip quickFilter={qf} active={isActive(qf)} onPress={pressQuickFilter} dimmed={drilled !== undefined} menu={chipMenu} /> : null;
        }}
        menu={{ onHide: id => showPill(id, false), onCustomise: chipMenu.onCustomise }} />
      {filtersOn >= 2 && <ClearAllButton onPress={() => dispatch({ type: 'clearAll', baseline, keep: shortcut ? 'shortcut' : crumbField })} />}
      {filtersOn >= 1 && <SaveAsButton onPress={() => setCaptured(captureQuickFilter({ ...queryState, search: draft }, baseline, viewState.sort))} />}
    </ScrollView>
    {/* v2 index.tsx:607-610: the panel mounts under the chips, above the products, and keeps scanning after a decode. */}
    {scannerOpen && onScan ? <CameraScannerPanel onClose={() => setScannerOpen(false)} onDetected={camera.onDetected}
      onOpen={camera.onOpen} scanCount={camera.scanCount} readiness={readiness} /> : null}
    {/* v2 index.tsx:613: under the scanner panel and above the locked notice. */}
    <StorageOutageBanner degraded={storageDegraded} onViewStatus={onOpenDatabaseHealth} />
    {/* v2 index.tsx:615: the locked notice is the column's last row, after the scanner panel. */}
    <LockedNotice lock={locked} />
  </View>;
  // v2's conditionsBeyond (browse/level-place.ts:53): what Clear filters can clear. The open level is the place, not a condition.
  // Nor is an open shortcut's search, nor a quick filter that changes nothing here (In Stock alone, or the settings' own sort).
  const sortDiffers = sort?.field !== viewState.sort?.field || sort?.dir !== viewState.sort?.dir;
  const conditionsOn = !filtersAtBaseline(beyond, baseline) || (!shortcut && (searching
    || (sortDiffers && quickFilters.some(isActive))));
  // v2's clearConditions: the search, the filters and a quick filter's sort go back to the baseline; the level stays.
  const clearFilters = () => dispatch({ type: 'appliedQuickFilterGone', baseline });
  // v2 counts no products: nothing narrows the baseline (pos/products/index.tsx:361, `!browsePlace && !conditionsOn`).
  const emptyStore = level === null && !conditionsOn;
  const conditions = [...(searching && !shortcut ? [`“${term.trim()}”`] : []), ...activeConditionLabels({
    products, filters: beyond, order: barOrder, placeField: crumbField, quickFilters, isActive, limits,
    hidden: shortcut ? [...hiddenPills, ...Object.keys(quickFilterToQueryPatch(shortcut.quickFilter).filters)] : hiddenPills,
  })].join(', ');
  const placeCount = level?.kind === 'term' ? terms.find(term => term.id === level.id)?.count : products.length;
  const placeName = level?.kind === 'term' ? level.name : undefined;
  // v2's none_match / none_match_in (pos/products/index.tsx:366-376).
  const emptyTitle = emptyStore ? 'No products yet' : conditionsOn && placeCount !== undefined && conditions
    ? `None of the ${placeCount} products${placeName === undefined ? '' : ` in ${placeName}`} match ${conditions}`
    : `Nothing here matches ${(conditionsOn && conditions) || 'the filters'}`;
  const emptyState = <EmptyState kind={emptyStore ? 'empty' : 'no-results'} title={emptyTitle}
    description={emptyStore ? 'Products you add to the store will appear here.' : undefined}
    action={conditionsOn ? { label: 'Clear filters', onPress: clearFilters } : undefined} />;
  function describe(quickFilter: QuickFilter): string { return describeQuickFilter(quickFilter, formatPrice); }
  // The root in the bar's own order, as v2.
  const shortcuts = viewState.browseBy !== 'shortcuts' ? [] : barOrder.flatMap(id => quickFilters.filter(qf => qf.id === id))
    .map(quickFilter => ({ quickFilter, description: describe(quickFilter) }));
  const rootEntries = { terms, shortcuts, onOpen: (place: BrowsePlace) => dispatch({ type: 'open', place }),
    onOpenShortcut: (quickFilter: QuickFilter) => dispatch({ type: 'openShortcut', quickFilter, baseline }) };
  const rootLabel = viewState.browseBy === 'shortcuts' ? SHORTCUTS_LABEL : field === 'tags' ? TAGS_LABEL : field === 'brands' ? BRANDS_LABEL : CATEGORIES_LABEL;
  const syncing = status === 'syncing' || status === 'starting';
  // The term set shows at the root, until a search, a chip or a quick filter displaces it with the products they match.
  const atRoot = browsing && level === null && !conditionsOn;
  // v2's footer count (`products/footer.tsx`): shown against total, after the sync state and any notice. At the
  // root it is v2's root tally (browse-root-footer.tsx); in a level, the level's products are the total.
  const shown = items.length, total = levelProducts.length;
  const countLabel = status === 'error' ? 'Sync failed' : notice ? notice.message ?? notice.code
    : syncing ? 'Syncing products…' : drilled ? optionsLabel(drillEntries.length) ?? '0 options' : atRoot ? `${field === null ? '' : `${(field === 'tags' ? tagsLabel : field === 'brands' ? brandsLabel : categoriesLabel)(terms.length)} · `}${productsLabel(baselineProducts.length)}`
    : shown < total ? `Showing ${shown.toLocaleString()} of ${total.toLocaleString()}`
    : total === 1 ? '1 product' : `${total.toLocaleString()} products`;
  // One level back from a level: the crumb's previous step and the parent tile's. The browse is flat, so that is the root.
  const backToRoot = () => dispatch({ type: 'open', place: null });
  // v2 mounts a crumb per pane with autoFocus (drill-in.tsx:64, term-grid.tsx:303): the key makes each step a new crumb.
  // It stands outside the level wrappers here, so its own LevelBack goes back one step, as v2's pane wrapper does.
  const crumbOf = (className?: string) => drilled || level !== null ? <LevelBack testID="catalogue-crumb-back" onBack={drilled ? () => setDrill(null) : backToRoot}>
    {drilled ? <BrowseCrumb rootLabel={rootLabel} key={`drill-${traits.getId(drilled)}`} autoFocus place={level} onRoot={() => { setDrill(null); dispatch({ type: 'open', place: null }); }}
      product={{ name: traits.getName(drilled), onBack: () => setDrill(null) }} className={className} />
    : <BrowseCrumb rootLabel={rootLabel} key={level?.kind === 'term' ? `term-${level.id}` : shortcut ? `shortcut-${shortcut.quickFilter.id}` : 'all'} autoFocus place={level} onRoot={backToRoot} className={className} />}
  </LevelBack> : undefined;
  const crumb = crumbOf();
  // v2's LevelBack (level-back.tsx) round the variations (drill-in.tsx:70) and a browse level (term-grid.tsx:295-296):
  // Escape inside goes back one step, the drill before the level. The root has no wrapper.
  const levelBack = (body: JSX.Element) => {
    const drillBody = drilled ? <LevelBack testID="catalogue-drill-back" onBack={() => setDrill(null)}>{body}</LevelBack> : body;
    return level === null ? drillBody : <LevelBack testID="catalogue-level-back" onBack={backToRoot}>{drillBody}</LevelBack>;
  };
  // v2's phone ground (packages/components/src/lib/ground.ts:60-72, `PHONE`): 16 from the screen's edge for the bar,
  // the chip row and the crumb (page-bar/index.tsx:86 `pl-4`, chip-row/index.tsx:29) and the tiles (data-table/
  // surface.tsx:49-55 `TileGround`). A window's head insets the search 12 and TallyUI's ProductGrid the tiles 8 (FlatList
  // `p-1` plus the cell's `p-1`), 4 apart, so on a phone the search and the crumb stand above the grid in the app's
  // own `px-4` head and the grid takes `px-2` (8 + 8). A window's tiles stand a gutter in, under the search's left
  // edge (lib/ground.ts:46-58 WINDOW `tiles: 'px-gutter'`), so the window head is `px-3` and the grid takes `px-1` (4 + 8).
  const tileGrid = drilled ? viewState.view !== 'table' : !atRoot && viewState.view === 'grid';
  const gridGutter = wide ? 'px-1' : 'px-2';
  // v2's crumb row (breadcrumb/index.tsx:49 `min-h-ctl ... pr-2`, term-grid.tsx:300-306): 44 px under the chip row's
  // 12, the tiles right under it. The grid's own 8 over its tiles is the last 8 of v2's 12, so the row starts 8 sooner
  // and `pt-4` keeps its words at v2's height.
  // One head for every view, the search always its first child: React keeps the input, and with it the keyboard, when the
  // view under it changes. Only the spacing follows the view: over the root and the table, 8 round the search and the crumb.
  const windowHead = <View testID="catalogue-window-head" className={tileGrid ? 'px-3 pt-2' : 'gap-2 px-3 py-2'}>
    {searchSlot}{crumbOf(tileGrid ? 'min-h-11 pt-4 pr-2' : undefined)}
  </View>;
  const productTile = (doc: any) => {
    const inCart = inCartCounts?.get(traits.getId(doc)) ?? 0;
    const entries = inlineEntries(doc);
    if (entries.length > 0) return <InlineVariableTile doc={doc} entries={entries} groups={traits.getVariantOptions?.(doc) ?? []}
      currency={currency} traits={traits} tile={<ProductTile doc={doc} fields={viewState.tileFields} tax={tax} inCart={inCart} />}
      onAdd={entry => onAddEntry?.(entry)} />;
    return <ProductTile doc={doc} fields={viewState.tileFields} tax={tax}
      inCart={inCart} onPress={onSelect || onAddEntry ? () => tap(doc) : undefined} />;
  };
  // As ProductGrid counts it: a level is empty when nothing in it is sellable.
  const levelEmpty = !items.some(doc => traits.isSellable(doc));
  const [syncPending, setSyncPending] = useState(false);
  function sync() {
    if (!onSync || syncing || syncPending) return;
    setSyncPending(true);
    // A failed sync reports itself through the replication's notice and status.
    onSync().catch(() => {}).finally(() => setSyncPending(false));
  }
  // v2 clears the search and the filters before the reset (components/data-table/footer.tsx:74); clearAll does both.
  function clearAndSync() {
    dispatch({ type: 'clearAll', baseline, keep: undefined });
    setSyncPending(true);
    onClearAndSync?.().catch(() => { toast({ type: 'error', title: 'Clear and Refresh failed' }); }).finally(() => setSyncPending(false));
  }

  return (
    <ConnectorProvider connector={connector} traitContext={{ currency }}>
      <View className="flex-1 bg-background">
        {hideBar ? null : <PosBar storeName={storeName} cashierName={cashierName} cashierControl={cashierControl}
          onSignOut={onSignOut} onOpenProducts={onOpenProducts} onOpenOrders={onOpenOrders} onOpenCoupons={onOpenCoupons} onOpenCustomers={onOpenCustomers}
          onOpenReports={onOpenReports} onOpenHealth={onOpenHealth} onOpenSettings={onOpenSettings} onOpenSupport={onOpenSupport} />}
        {/* No inset of its own: the search row, the chips and the grid sit in TallyUI's px-3, v2's 12 px page gutter
            (monorepo apps/main/global.css:30 `--spacing-gutter: calc(var(--spacing) * 3)`; pos/products/index.tsx:551). */}
        <View testID="pos-products-column" className="flex-1">
        <CatalogueDisplayOptions state={viewState} onChange={changeViewState} products={products} quickFilterCount={quickFilters.length}
          open={settingsOpen} onOpenChange={setSettingsOpen} onCustomiseFilterBar={() => setFilterBarOpen(true)} />
        {/* The dialog does not belong to the search row, so it stands on its own here. */}
        <FilterBarDialog open={filterBarOpen || captured !== null} onOpenChange={open => { setFilterBarOpen(open); if (!open) { setCaptured(null); setBarStart(null); } }}
          quickFilters={quickFilters} onChange={changeQuickFilters} hiddenPills={hiddenPills} onShowPill={showPill} products={products} connector={connector} currency={currency}
          baseline={baseline} baselineSort={viewState.sort} captured={captured} start={barStart} order={barOrder} onOrderChange={setBarOrder} />
        {message ? <Text>{message}</Text> : null}
        {/* Outside the dimmed products (v2 index.tsx:619). The phone head: 8 round the search and the crumb, at v2's phone gutter. */}
        {wide ? windowHead : <View testID="catalogue-phone-head" className="gap-2 px-4 py-2">{searchSlot}{crumb}</View>}
        {/* v2 index.tsx:619-620: the products' own View, dimmed while counting. */}
        <View testID="register-products" className={`flex-1${locked === 'counting' ? ' opacity-40' : ''}`}>
        {/* v2's drill-in.tsx in the table: the variations as rows under the crumb. Its key keeps its sort its own, forgotten on leaving. */}
        {levelBack(drilled && viewState.view === 'table' ? <ProductTable
          key={`variations-${traits.getId(drilled)}`}
          testID="catalogue-variations-table"
          items={drillEntries.map(entry => variationRowItem(traits.getId(drilled), entry))}
          resizableColumns
          columns={columns}
          onSelect={item => onAddEntry?.(item.entry)}
        />
        : drilled ? <ProductGrid
          className={gridGutter}
          items={[drilled, ...drillEntries.map(entry => ({ id: `variation-${entry.variant.id}`, entry }))]}
          numColumns={numColumns}
          renderItem={(item, index) => index === 0
            ? <ParentTile doc={drilled} fields={viewState.tileFields} tax={tax} onBack={() => setDrill(null)} />
            : <VariationTile entry={item.entry} fields={viewState.tileFields} tax={tax} inCart={inCartCounts?.get(item.entry.variant.id) ?? 0} onPress={() => onAddEntry?.(item.entry)} />}
        />
        : atRoot ? viewState.view === 'grid'
          ? <BrowseRootGrid {...rootEntries} numColumns={numColumns} />
          : <BrowseRootTable {...rootEntries} />
        : viewState.view === 'grid' ? level === null ? <ProductGrid
          testID="catalogue-grid"
          className={gridGutter}
          items={items}
          numColumns={numColumns}
          renderItem={productTile}
          emptyState={emptyState}
        />
        // v2's TermLevelGrid (term-grid.tsx): the opened place's own tile in slot 0 is the way back, then its
        // products. A level with no products keeps slot 0 and shows the empty state under it.
        : <View className="flex-1">
          <ProductGrid
            testID="browse-level"
            className={`${levelEmpty ? 'flex-none' : ''} ${gridGutter}`.trim()}
            items={[{ id: PARENT_SLOT_ID }, ...items]}
            numColumns={numColumns}
            renderItem={(doc, index) => index === 0
              ? <ParentTermTile place={level} count={level.kind === 'term' ? terms.find(term => term.id === level.id)?.count : undefined}
                description={shortcut ? describe(shortcut.quickFilter) : undefined} onBack={backToRoot} />
              : productTile(doc)}
          />
          {levelEmpty && <View testID="browse-level-empty" className="items-center justify-center p-4">{emptyState}</View>}
        </View> : <ProductTable
          items={tableItems}
          resizableColumns
          sortItems={false}
          columns={columns}
          sort={sort}
          onSortChange={next => { dispatch({ type: 'sortSettingChanged' }); setViewState({ ...viewState, sort: next }); }}
          onSelect={onSelect || onAddEntry ? item => isVariationRow(item) ? onAddEntry?.(item.entry) : tap(item) : undefined}
          emptyState={emptyState}
        />)}
        </View>
        <View testID="data-table-caption-row" className="flex-row items-center gap-2 px-3 py-2">
          <View testID="data-table-caption-start" className="min-w-0 flex-1 flex-row items-center">{captionStart}</View>
          <Text testID="data-table-count" className="text-sm text-muted-foreground">{countLabel}</Text>
          {onSync ? <SyncButton testID="catalogue-sync" size={16} active={syncing || syncPending} onSync={sync} onClearAndSync={onClearAndSync ? clearAndSync : undefined} /> : null}
        </View>
        </View>
      </View>
    </ConnectorProvider>
  );
}
