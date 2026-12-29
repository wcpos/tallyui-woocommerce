// v2's always-visible catalogue filter chips (WCPOS monorepo
// `packages/core/src/screens/main/pos/products/filter-bar/filter-bar.tsx`): Stock status, Featured,
// On Sale, Category, Tag and Brand, in v2's `BUILT_IN_PILL_IDS` order.
import { Fragment, useRef, useState } from 'react';
import type { ComponentType, JSX, ReactElement, ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Circle, Path, Rect } from 'react-native-svg';
import {
  Combobox, ComboboxItem, ComboboxList, createSvgIcon, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, FeaturedIcon, Select, SelectContent, SelectGroup,
  SelectItem, SelectTrigger, Text, Tooltip, TooltipContent, TooltipTrigger, XIcon,
} from '@tallyui/components';
import type { SvgIconProps } from '@tallyui/components';
import { Combobox as ComboboxPrimitive, Popover } from '@tallyui/primitives';
import { termsOf, type BrowseField } from '../lib/catalogue/browse-terms';
import { BUILT_IN_PILL_IDS, BUILT_IN_PILL_LABELS, type BuiltInPillId } from '../lib/catalogue/filter-bar-pills';
import { pillDrawsLit } from '../lib/catalogue/quick-filters';
import type { CatalogueFilters, QuickFilter, QuickFilterStockStatus } from '../lib/catalogue/quick-filters';
import { FiltersIcon, FolderIcon } from './icons';

export const WarehouseIcon = createSvgIcon('WarehouseIcon', () => <>
  <Path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z" />
  <Path d="M6 18h12" />
  <Path d="M6 14h12" />
  <Rect x={6} y={10} width={12} height={12} />
</>);
export const CurrencyIcon = createSvgIcon('CurrencyIcon', () => <>
  <Circle cx={12} cy={12} r={10} />
  <Path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
  <Path d="M12 18V6" />
</>);

const STOCK_LABELS: Record<QuickFilterStockStatus, string> = { instock: 'In Stock', outofstock: 'Out of Stock', onbackorder: 'On Backorder' };

/** v2's Chip tone, the one source for every chip here (monorepo packages/components/src/chip/index.tsx:163): on, the
 *  selected tint as fill and border, so the border keeps its width but is not seen; off, the card with a border. */
export function chipToneClassName(on: boolean): string {
  return on ? 'border-selected bg-selected' : 'border-border bg-card';
}

/** v2's one ink for a chip's icon, label and clear (chip/index.tsx:106, through TextClassContext). */
export function chipInkClassName(on: boolean): string {
  return on ? 'text-selected-foreground' : 'text-foreground';
}

/** v2's chip: fully rounded, the tone above; v2's Chip `dimmed` is `opacity-45`.
 *  `h-11` is the default Chip's `h-ctl px-3`, 44 px (monorepo packages/components/src/chip/index.tsx:158). */
export function filterChipClassName(active: boolean, dimmed = false): string {
  return 'h-11 flex-row items-center gap-1.5 self-start rounded-full border px-3 ' + chipToneClassName(active)
    + (dimmed ? ' opacity-45' : '');
}

export function filterChipTextClassName(active: boolean): string {
  return 'text-base ' + chipInkClassName(active);
}

/** An on chip's icon and clear take its ink (chip/index.tsx:106); an off chip's icon keeps its own. */
const chipGlyphClassName = (on: boolean) => (on ? chipInkClassName(true) : undefined);

/** v2's clear cell (chip/index.tsx:211-222): the chip's height square (`min-w-ctl`, 44 px = `h-11`), spanning its
 *  height, and `-mr-3` cancels the chip's `px-3` end padding. Shared by every filter chip with a clear. */
export const CHIP_CLEAR_CELL_CLASS = 'min-w-11 -mr-3 items-center justify-center self-stretch';
/** v2's clear mark, `<Icon name="close" size="sm" />` (chip/index.tsx:239; icon/index.tsx:29 `sm` is `size-4`). */
export const CHIP_CLEAR_GLYPH_SIZE = 16;

/** v2's tooltip on a dimmed chip (core en.json `pos_products.product_filter_not_in_variations`). */
const DIMMED_CHIP_TOOLTIP = 'A product filter; not used inside a product’s variations.';

/** v2's dimmed slot (filter-bar.tsx:182-191): the dimmed chip is the trigger of a tooltip that says why it is off,
 *  with no menu around it. The chip stays disabled, as v2's Chip `dimmed` is, so a press reaches nothing; v2's web
 *  tooltip opens on hover, and so does TallyUI's (@tallyui 6.19.0), on a wrapper, after v2's 700 ms delay, hiding on pointerdown as Radix does. */
export function DimmedChipTooltip({ children }: { children: ReactElement }): JSX.Element {
  return <Tooltip>
    <TooltipTrigger asChild><Pressable role="none" focusable={false}>{children}</Pressable></TooltipTrigger>
    <TooltipContent><Text>{DIMMED_CHIP_TOOLTIP}</Text></TooltipContent>
  </Tooltip>;
}

/** v2's BarSlot (filter-bar.tsx:141-251): a long press opens the chip's menu from a hidden trigger laid over the chip. */
export function LongPressMenu({ chip, children }: { chip(onLongPress: () => void): JSX.Element; children: ReactNode }): JSX.Element {
  const trigger = useRef<View & { open?(): void }>(null);
  return <View className="relative">
    <DropdownMenu>
      {chip(() => trigger.current?.open?.())}
      <DropdownMenuTrigger ref={trigger} className="absolute inset-0" pointerEvents="none" tabIndex={-1} aria-hidden />
      <DropdownMenuContent>{children}</DropdownMenuContent>
    </DropdownMenu>
  </View>;
}

/** v2's Customise row, on every chip's menu (filter-bar.tsx:233-240, core en.json:1238). */
export function CustomiseMenuItem({ id, onPress }: { id: string; onPress(): void }): JSX.Element {
  return <DropdownMenuItem testID={`filter-bar-menu-customize-${id}`} className="gap-2" onPress={onPress}>
    <FiltersIcon size={18} strokeWidth={1.5} className="text-foreground" /><Text>Customise filter bar</Text></DropdownMenuItem>;
}

/** v2's built-in chip menu (filter-bar.tsx:215-240): Hide from bar, then Customise filter bar. */
export type PillMenu = { onHide(id: BuiltInPillId): void; onCustomise(): void };

/** A copy of the filters with the key deleted: a key set to `undefined` would still hide every product. */
function without(filters: CatalogueFilters, field: keyof CatalogueFilters): CatalogueFilters {
  const next = { ...filters };
  delete next[field];
  return next;
}

/** The limits nothing else on the bar shows (unshownLimits), the baseline each goes back to, and a limit in words. */
export interface UnshownLimits { keys: readonly (keyof CatalogueFilters)[]; baseline: CatalogueFilters; describe(key: keyof CatalogueFilters): string }

interface ChipOption { value: string; label: string; testID: string }

/** The distinct terms the synced products carry, by name. */
export function termOptions(products: any[], field: BrowseField, prefix: string): ChipOption[] {
  const names = new Map<number, string>();
  for (const doc of products) {
    for (const term of termsOf(doc, field)) if (!names.has(term.id)) names.set(term.id, term.name);
  }
  return [...names].sort(([, a], [, b]) => a.localeCompare(b))
    .map(([id, name]) => ({ value: String(id), label: name, testID: `${prefix}-option-${id}` }));
}

/** v2's useActiveConditionLabels (filter-bar.tsx:63-123): the lit, shown pills and the active quick filters, in bar order, the place's own field left out.
 *  Beyond v2, the limits only the row's extra chips show are named too, as the row draws them; a text said twice (a quick
 *  filter called "On Sale") is given once, and selected terms without a name are counted, as on the pill. */
export function activeConditionLabels({ products, filters, order, hidden, placeField, quickFilters, isActive, limits }: {
  products: any[]; filters: CatalogueFilters; order: readonly string[]; hidden: readonly string[];
  placeField?: BrowseField; quickFilters: readonly QuickFilter[]; isActive(qf: QuickFilter): boolean; limits?: UnshownLimits;
}): string[] {
  const labels = order.flatMap(id => {
    if (!BUILT_IN_PILL_IDS.includes(id as BuiltInPillId)) {
      const qf = quickFilters.find(qf => qf.id === id);
      return qf && isActive(qf) ? [qf.label] : [];
    }
    if ((hidden.includes(id) && !limits?.keys.includes(id as BuiltInPillId)) || id === placeField) return [];
    if (id === 'stock_status') return filters.stock_status === undefined ? [] : [STOCK_LABELS[filters.stock_status]];
    if (id === 'featured' || id === 'on_sale') return filters[id] === true ? [BUILT_IN_PILL_LABELS[id]] : [];
    if (id === 'categories' || id === 'tags' || id === 'brands') {
      const ids = filters[id] ?? [];
      if (ids.length === 0) return [];
      const named = termOptions(products, id, id === 'categories' ? 'category' : 'tag')
        .filter(option => ids.includes(Number(option.value)));
      if (named.length === 0) return [{ categories: 'Category', tags: 'Tag', brands: 'Brand' }[id]];
      const unnamed = ids.filter(termId => !named.some(option => option.value === String(termId))).length;
      return [named.map(option => option.label).join(', ') + (unnamed > 0 ? ` +${unnamed}` : '')];
    }
    return [];
  });
  return [...new Set([...labels, ...(limits?.keys ?? []).filter(key => !pillDrawsLit(key, filters[key])).map(key => limits!.describe(key))])];
}

/** v2's search box copy for the term chips (core en.json:771 common.search_categories, :779 common.search_tags). */
const TERM_SEARCH = { categories: 'Search Categories', tags: 'Search Tags', brands: 'Search Brands' } as const;

/** v2's term chip menu (filter-bar.tsx:344-381, collection-search.tsx:74-86): a search box over the terms, narrowing
 *  by name, and the empty copy on a miss. Flat: v2's category tree needs parent data the connector does not sync.
 *  The primitives' Popover anchors it under the chip (TallyUI's ComboboxContent does no positioning), and its
 *  overlay closes it on an outside press, as menu-chip.tsx does; v2's panel is `max-h-75 w-80` (combobox.tsx:183). */
export function TermSearchMenu({ testID, options, selected, emptyText, search, onChoose, onLongPress, children }: {
  testID: string; options: ChipOption[]; selected: { value: string; label: string } | undefined;
  emptyText?: string; search: string; onChoose(value: string): void; onLongPress?(): void; children: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const toggle = (next: boolean) => { setOpen(next); if (!next) setText(''); };
  const term = text.trim().toLowerCase();
  const shown = options.filter(option => option.label.toLowerCase().includes(term));
  return <Popover.Root open={open} onOpenChange={toggle}>
    <Popover.Trigger asChild>
      <Pressable testID={testID} role="button" className="flex-row items-center gap-1.5" onLongPress={onLongPress}>{children}</Pressable>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Overlay testID={`${testID}-overlay`} style={StyleSheet.absoluteFill} />
      <Popover.Content testID={`${testID}-menu`} align="start" sideOffset={4}
        className="z-50 max-h-75 w-80 rounded-md border border-border bg-popover p-1 shadow-md outline-none">
        {/* Inside the portal: the primitives' Portal carries only the Popover's own context across. */}
        <Combobox value={selected} onValueChange={option => { if (option) onChoose(option.value); }}
          open={open} onOpenChange={toggle} searchValue={text} onSearchValueChange={setText}>
          {/* v2's ComboboxInput: focused on open, `mb-2` above the rows (combobox.tsx:238-245), a 44 field. The unstyled
              primitive: TallyUI's styled one adds `flex-1`, which folds the field's height in this column. */}
          <ComboboxPrimitive.Input asChild placeholder={search}>
            <TextInput testID={`${testID}-search`} autoFocus placeholderTextColorClassName="accent-muted-foreground"
              className="mb-2 h-11 shrink-0 rounded-md border border-border px-3 text-base text-foreground web:outline-none" />
          </ComboboxPrimitive.Input>
          <ComboboxList testID={`${testID}-list`}>
            {shown.length ? shown.map(option => <ComboboxItem key={option.value} value={option.value} label={option.label}
              testID={option.testID}><Text>{option.label}</Text></ComboboxItem>)
              /* v2's ComboboxEmpty row (combobox.tsx:312-317); TallyUI's prints fixed copy. */
              : <Text testID={`${testID}-empty`} className="px-2 py-1.5 text-base">{emptyText}</Text>}
          </ComboboxList>
        </Combobox>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function SelectChip({ field, icon: Icon, active, dimmed = false, label, extra, selected, options, emptyText, search, onChoose, onRemove, onLongPress }: {
  field: 'stock_status' | BrowseField;
  icon: ComponentType<SvgIconProps>;
  active: boolean;
  dimmed?: boolean;
  label: string;
  extra: number;
  selected: { value: string; label: string } | undefined;
  options: ChipOption[];
  emptyText?: string;
  /** The term chips' search box copy: a searchable menu in place of the plain Select. */
  search?: string;
  onChoose(value: string): void;
  onRemove(): void;
  /** Opens the chip's menu; react-native-web drops the press after a long press, so the Select stays shut. */
  onLongPress?(): void;
}): JSX.Element {
  // v2's DimmedChip: a dimmed chip is a plain chip with its label and no menu, the tooltip's trigger itself.
  if (dimmed) return <DimmedChipTooltip>
    <Pressable testID={`filter-pill-${field}`} role="button" disabled className={filterChipClassName(active, true)}>
      <Icon size={16} className={chipGlyphClassName(active)} />
      <Text className={filterChipTextClassName(active)}>{label}</Text>
      {extra > 0 && <Text className={filterChipTextClassName(active)}>{`+${extra}`}</Text>}
    </Pressable>
  </DimmedChipTooltip>;
  const face = <>
    <Icon size={16} className={chipGlyphClassName(active)} />
    <Text className={filterChipTextClassName(active)}>{label}</Text>
    {extra > 0 && <Text className={filterChipTextClassName(active)}>{`+${extra}`}</Text>}
  </>;
  return <View className={filterChipClassName(active)}>
    {search && field !== 'stock_status' ? <TermSearchMenu testID={`filter-pill-${field}`} options={options} selected={selected} emptyText={emptyText}
      search={search} onChoose={onChoose} onLongPress={onLongPress}>{face}</TermSearchMenu> : <Select value={selected} onValueChange={option => { if (option) onChoose(option.value); }}>
      {/* v2's filter chips draw no chevron (filter-bar). */}
      <SelectTrigger testID={`filter-pill-${field}`} chevron={false} onLongPress={onLongPress} className="h-auto w-auto justify-start gap-1.5 rounded-none border-0 bg-transparent px-0 py-0">
        {face}
      </SelectTrigger>
      <SelectContent><SelectGroup>
        {options.length === 0 && emptyText ? <Text>{emptyText}</Text> : options.map(option =>
          <SelectItem key={option.value} value={option.value} label={option.label} testID={option.testID}><Text>{option.label}</Text></SelectItem>)}
      </SelectGroup></SelectContent>
    </Select>}
    {/* The clear sits beside the Select's trigger, not in it, so its press never opens the menu. */}
    {active && <Pressable testID={`filter-pill-remove-${field}`} role="button" accessibilityLabel={`Remove filter: ${label}${extra > 0 ? ` +${extra}` : ''}`}
      className={CHIP_CLEAR_CELL_CLASS} onPress={onRemove}>
      <XIcon size={CHIP_CLEAR_GLYPH_SIZE} className={chipGlyphClassName(true)} />
    </Pressable>}
  </View>;
}

/** Beyond v2: a limit in force that no pill can draw (a price, a type, a `false`), in words, with the clear that takes it off. */
function LimitChip({ field, text, dimmed, onRemove }: { field: string; text: string; dimmed: boolean; onRemove(): void }): JSX.Element {
  const chip = <View testID={`filter-limit-${field}`} className={filterChipClassName(true, dimmed)}>
    <Text className={filterChipTextClassName(true)}>{text}</Text>
    {!dimmed && <Pressable testID={`filter-limit-remove-${field}`} role="button" accessibilityLabel={`Remove filter: ${text}`} className={CHIP_CLEAR_CELL_CLASS} onPress={onRemove}>
      <XIcon size={CHIP_CLEAR_GLYPH_SIZE} className={chipGlyphClassName(true)} />
    </Pressable>}
  </View>;
  return dimmed ? <DimmedChipTooltip>{chip}</DimmedChipTooltip> : chip;
}

export interface CatalogueFilterChipsProps {
  products: any[];
  filters: CatalogueFilters;
  onChange(next: CatalogueFilters): void;
  /** v2's `level === 'variations'` (filter-bar.tsx): while a product is drilled into, every chip but Stock status is
   * dimmed and opens nothing, since a product filter does not apply to its variations. */
  dimmed?: boolean;
  /** v2's `place.field` (filter-bar.tsx:505, `item.id === place?.field` draws nothing): the field an open browse
   * level's crumb owns. The crumb is the place, so that field's own chip folds away; the other chips stay. */
  placeField?: BrowseField;
  /** Drawn last in the row: the Products screen's Clear all (v2 components/product/filter-bar/index.tsx:61-65). */
  trailing?: ReactNode;
  /** The built-ins switched off in the Filter bar dialog (v2 filter-bar.tsx:505, `!item.show` draws nothing). */
  hidden?: readonly BuiltInPillId[];
  /** Beyond v2: each of these gets its switched-off pill back while it is in force, or a chip of its own after the last one. */
  limits?: UnshownLimits;
  /** The shared order of built-in pills and quick filters; defaults to the built-ins. */
  order?: readonly string[];
  /** Renders an ordered id that is not a built-in pill. */
  renderOther?: (id: string) => ReactNode;
  /** The long-press menu on each chip; the Products screen has none. */
  menu?: PillMenu;
}

export function CatalogueFilterChips({ products, filters, onChange, dimmed = false, placeField, trailing, hidden = [], limits, menu, order, renderOther }: CatalogueFilterChipsProps): JSX.Element {
  const stock = filters.stock_status;
  const stockLabel = stock !== undefined && stock in STOCK_LABELS ? STOCK_LABELS[stock] : undefined;
  /** A pill on the bar takes its key off; a limit shown only while it is in force goes back to the baseline's value (only the stock has one). */
  function takeOff(field: keyof CatalogueFilters): void {
    const back = limits?.keys.includes(field) ? limits.baseline[field] : undefined;
    onChange(back === undefined ? without(filters, field) : { ...filters, [field]: back });
  }
  /** v2's BarSlot: a long press opens the chip's menu; a dimmed chip opens nothing (filter-bar.tsx:147-149). */
  function slot(id: BuiltInPillId, chip: (onLongPress?: () => void) => JSX.Element): JSX.Element {
    if (!menu || (dimmed && id !== 'stock_status')) return chip();
    return <LongPressMenu chip={chip}>
      {/* v2's row leads with an eye-off icon (`Icon name="hide"`); the app has none and new icons wait on a licence
          check, so a blank of the icon's size keeps the label in line with Customise's. */}
      {!hidden.includes(id) && <DropdownMenuItem testID={`filter-bar-menu-hide-${id}`} className="gap-2" onPress={() => menu.onHide(id)}>
        <View className="size-[18px]" /><Text>Hide from bar</Text></DropdownMenuItem>}
      <CustomiseMenuItem id={id} onPress={menu.onCustomise} />
    </LongPressMenu>;
  }
  function termChip(field: BrowseField, prefix: string, baseLabel: string, emptyText: string): JSX.Element | null {
    if (field === placeField) return null;
    const options = termOptions(products, field, prefix);
    const ids = filters[field] ?? [];
    // The first selected term with a name, so the pill and the sentence name the same one; else the first id.
    const named = ids.map(id => options.find(option => option.value === String(id))).find(option => option !== undefined);
    const shownTerm = named ?? (ids.length > 0 ? { value: String(ids[0]), label: `#${ids[0]}` } : undefined);
    return slot(field, onLongPress => <SelectChip field={field} icon={FolderIcon} active={ids.length > 0} dimmed={dimmed} label={shownTerm?.label ?? baseLabel} extra={Math.max(ids.length - 1, 0)}
      selected={shownTerm} options={options} emptyText={emptyText} search={TERM_SEARCH[field]}
      onChoose={value => onChange({ ...filters, [field]: [Number(value)] })} onRemove={() => onChange(without(filters, field))} onLongPress={onLongPress} />);
  }
  /** v2's toggle pills: a press turns the field on, or takes its key off the filters. */
  function toggleChip(field: 'featured' | 'on_sale', Icon: ComponentType<SvgIconProps>): JSX.Element {
    const on = filters[field] === true;
    const chip = (onLongPress?: () => void) => <Pressable testID={`filter-pill-${field}`} role="button" aria-pressed={on} disabled={dimmed}
      className={filterChipClassName(on, dimmed)} onLongPress={onLongPress}
      onPress={() => onChange(on ? without(filters, field) : { ...filters, [field]: true })}>
      <Icon size={16} className={chipGlyphClassName(on)} />
      <Text className={filterChipTextClassName(on)}>{BUILT_IN_PILL_LABELS[field]}</Text>
    </Pressable>;
    return dimmed ? <DimmedChipTooltip>{chip()}</DimmedChipTooltip> : slot(field, chip);
  }
  function pill(id: BuiltInPillId): JSX.Element | null {
    if (id === 'stock_status') return slot('stock_status', onLongPress => <SelectChip field="stock_status" icon={WarehouseIcon} active={'stock_status' in filters} label={stockLabel ?? 'Stock Status'} extra={0}
      selected={stockLabel === undefined ? undefined : { value: stock!, label: stockLabel }}
      options={(Object.keys(STOCK_LABELS) as QuickFilterStockStatus[]).map(value => ({ value, label: STOCK_LABELS[value], testID: `stock-status-option-${value}` }))}
      onChoose={value => onChange({ ...filters, stock_status: value as QuickFilterStockStatus })}
      onRemove={() => takeOff('stock_status')} onLongPress={onLongPress} />);
    if (id === 'featured') return toggleChip('featured', FeaturedIcon);
    if (id === 'on_sale') return toggleChip('on_sale', CurrencyIcon);
    if (id === 'categories') return termChip('categories', 'category', 'Category', 'No category found');
    if (id === 'tags') return termChip('tags', 'tag', 'Tag', 'No tag found');
    if (id === 'brands') return termChip('brands', 'brand', 'Brand', 'No brand found');
    return null;
  }
  const comesBack = (id: BuiltInPillId) => limits?.keys.includes(id) && pillDrawsLit(id, filters[id]);
  // Both callers (the till's catalogue-chip-row, the Products screen's products-chip-row) draw it in v2's horizontal ChipRow.
  return <View testID="filter-chips" className="flex-row items-center gap-2">
    {(order ?? BUILT_IN_PILL_IDS).map(id => <Fragment key={id}>
      {BUILT_IN_PILL_IDS.includes(id as BuiltInPillId)
        ? hidden.includes(id as BuiltInPillId) && !comesBack(id as BuiltInPillId) ? null : pill(id as BuiltInPillId) : renderOther?.(id) ?? null}
    </Fragment>)}
    {limits?.keys.filter(key => !pillDrawsLit(key, filters[key]))
      .map(key => <LimitChip key={key} field={key} text={limits.describe(key)} dimmed={dimmed} onRemove={() => takeOff(key)} />)}
    {trailing}
  </View>;
}
