import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { Platform, Pressable, ScrollView, View, type ViewProps } from 'react-native';
import { Path } from 'react-native-svg';
import { createSvgIcon, StatusBadge, Text } from '@tallyui/components';
import type { Order } from '@tallyui/pos';
import { plainMoney, useFormatStoreMoney } from '../lib/money/store-money';
import { paidMark } from '../lib/sale/paid-mark';
import { tabWho } from '../lib/sale/tab-who';
import { holdsSomething } from '../lib/sale/typed-address';
import { ChevronDownIcon } from './select-chevron';
import { useReducedMotion } from './slide-over';

// lucide `chevron-up` / `chevron-down`: v2's count cell points the way the list will travel (cart/tabs.tsx).
const ChevronUpIcon = createSvgIcon('ChevronUpIcon', () => <Path d="m18 15-6-6-6 6" />);

// The ages tick once a minute (v2 cart/open-orders-list.tsx AGE_TICK_MS).
export const AGE_TICK_MS = 60_000;
// A cart parked for an hour is one somebody forgot: its tab shows its age in the warning tone
// (v2 cart/open-orders-list.tsx STALE_AFTER_MS).
export const STALE_AFTER_MS = 60 * 60_000;
const HOUR_MS = 3_600_000;
// The widest + cell, reserved so the blank cart's wider + cannot toggle the count cell (v2 cart/tab-window.ts NEW_TAB_WIDTH).
const NEW_TAB_WIDTH = 112;
// Every tab stays a touch target however short its label (v2 cart/tab-window.ts TAB_MIN, set on each tab in cart/tabs.tsx).
export const TAB_MIN = 96;
// Scroll events closer together than this are one movement of the strip (v2 cart/tabs.tsx SCROLL_IDLE_MS).
const SCROLL_IDLE_MS = 150;

// v2 cart/tab-window.ts centredOffset: the open tab's centre sits at the row's centre, clamped to the row's two ends.
function centredOffset(rowWidth: number, contentWidth: number, tabX: number, tabWidth: number): number {
  return Math.max(0, Math.min(tabX + tabWidth / 2 - rowWidth / 2, contentWidth - rowWidth));
}

// v2 cart/tab-window.ts, a phone: the row starts at the start of the tab before the open one when both fit, else at the
// open tab's own start; never through a tab, except when the row's end stops it.
function leadingOffset(rowWidth: number, contentWidth: number, tabX: number, tabWidth: number, previousX: number | undefined): number {
  const start = previousX !== undefined && tabX + tabWidth - previousX <= rowWidth ? previousX : tabX;
  return Math.max(0, Math.min(start, contentWidth - rowWidth));
}

/**
 * The strip's carts, oldest first, newer carts joining on the right; the current cart keeps its place, so a press only
 * selects (v2 open-orders-scope.ts OPEN_ORDERS_SORT: date created, then id); without currentOpenedAt it goes last. The
 * blank cart (no lines) has no tab. The tabs and the till chords both read this order.
 */
export function stripCartIds(parked: readonly { id: string; parkedAt: string }[], current: { id: string; lineItems: readonly unknown[] },
  currentOpenedAt: string | undefined): string[] {
  // The store hands them over newest first, so sort a copy.
  const sorted = [...parked].sort((a, b) => a.parkedAt.localeCompare(b.parkedAt) || a.id.localeCompare(b.id));
  const place = currentOpenedAt === undefined ? -1
    : sorted.findIndex(cart => (cart.parkedAt.localeCompare(currentOpenedAt) || cart.id.localeCompare(current.id)) > 0);
  const ids = sorted.map(cart => cart.id);
  if (current.lineItems.length > 0) ids.splice(place < 0 ? ids.length : place, 0, current.id);
  return ids;
}

export interface OpenOrderTabsParked {
  id: string; parkedAt: string; totalMinor: number;
  paidMinor?: number; balanceDueMinor?: number;
  /** The currency it was parked in; a sale parked by an older version has none and reads in the store's. */
  currency?: string;
  lines: readonly { name: string }[];
  customer?: { name: string } | null;
  fees?: readonly { name: string }[];
  shipping?: readonly { name: string }[];
}

export interface OpenOrderTabsCurrent extends Pick<Order, 'addresses' | 'addressSource' | 'taxExempt' | 'fees' | 'shipping' | 'discounts' | 'coupons' | 'note'> {
  id: string; totalMinor: number;
  paidMinor?: number; balanceDueMinor?: number;
  lineItems: readonly { name: string }[];
  customer: { name: string; taxIdSource?: 'customer' | 'sale' } | null;
}

export interface OpenOrderTabsProps {
  parked: readonly OpenOrderTabsParked[];
  current: OpenOrderTabsCurrent;
  /** When the current cart was first parked: its place among the parked tabs. Without it the cart goes last. */
  currentOpenedAt?: string;
  currency: string;
  locale?: string;
  /** Resume a parked cart (sale-screen's onResume): resolves null when done, or a message. */
  onSelect: (parkedId: string) => Promise<string | null>;
  /** Park the current sale and start a blank one (sale-screen's onPark). */
  onNew: () => Promise<string | null>;
  onError: (message: string) => void;
  /** Open the full list of open orders; the count cell that calls it shows only when the tabs overflow. */
  onOpenList?: () => void;
  /** The list is open: the count cell's chevron points down, back the way it closes. */
  listOpen?: boolean;
  /** The clock the tab ages read; tests pass their own. */
  now?: () => number;
  /** A phone: each tab is one line, the name then the amount (v2 TabContent's `phone`); otherwise the amount sits under the name. */
  compact?: boolean;
  /** A picked order is taking the open one's place: the strip waits with scrolling until it is open. */
  switching?: boolean;
}

/** The open-order strip under the cart: parked carts, the current sale, then + (WCPOS v2 cart/tabs.tsx). */
export function OpenOrderTabs({ parked, current, currentOpenedAt, currency, locale, onSelect, onNew, onError, onOpenList, listOpen = false, now = Date.now, compact = false, switching = false }: OpenOrderTabsProps): JSX.Element {
  const formatMoney = useFormatStoreMoney();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(now);
  const [stripWidth, setStripWidth] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  // The ScrollView's own width (v2's rowWidth) and each tab's measured width, for the scroll into view.
  const [viewportWidth, setViewportWidth] = useState(0);
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const scrollRef = useRef<ScrollView>(null);
  // The cashier scrolled the strip: leave it where they put it until the selection changes (v2 `dragged`).
  const dragged = useRef(false);
  // The browser does not say who scrolled: while this timer runs, a scroll event is the strip's own (v2 `programmatic`).
  // A scroll the cashier starts before it runs out counts as the strip's own to its end (v2 is the same).
  const programmatic = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const endProgrammatic = () => { clearTimeout(programmatic.current); programmatic.current = undefined; };
  const trackProgrammatic = () => { clearTimeout(programmatic.current); programmatic.current = setTimeout(endProgrammatic, SCROLL_IDLE_MS); };
  // Ended, not only cleared: react-native-web sends one more scroll callback after the strip is gone.
  useEffect(() => endProgrammatic, []);
  const reducedMotion = useReducedMotion();
  // The first scroll is the strip finding its place on mount: it lands; every later one slides (v2 `settled`).
  const settled = useRef(false);
  const clock = useRef(now);
  clock.current = now;
  useEffect(() => {
    const timer = setInterval(() => setNowMs(clock.current()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  // The blank cart has no tab of its own: + is its tab, and pressing + there is a place, not an action (v2).
  const fresh = current.lineItems.length === 0;
  // v2's rowOverflows: the tabs overflow once they need more than the strip less the widest + cell.
  // The row is never narrower than its tabs at TAB_MIN, so the count cell shows exactly when v2's does.
  const rowWidth = Math.max(contentWidth, (parked.length + (fresh ? 0 : 1)) * TAB_MIN);
  const overflow = stripWidth > 0 && rowWidth > stripWidth - NEW_TAB_WIDTH;
  // v2 seeds every walk-in cart with the guest's own name, "Guest" (hooks/use-guest-customer.ts, read by
  // contexts/current-order/use-new-order.ts), so its tabWho returns that name and every tab, phone or wide,
  // reads "Guest $16.83", never the contents. Tally's walk-in cart has no customer, so the tab reads no contents.
  const who = (customerName: string | undefined) => tabWho({ customerName, lines: [] });

  const ids = stripCartIds(parked, current, currentOpenedAt);
  // null marks the current cart's slot.
  const sorted = ids.map(id => id === current.id && !fresh ? null : parked.find(cart => cart.id === id)!);
  const openCount = ids.length;
  const selectedId = fresh ? 'new' : current.id;
  // v2 cart/tab-window.ts tabOffsets: a tab's x is the sum of the measured widths before it; an unmeasured one stops the sum.
  let selected: { x: number; width: number; previousX: number | undefined } | undefined;
  for (let index = 0, x = 0, previousX: number | undefined; index < ids.length; index++) {
    const width = widths.get(ids[index]);
    if (width === undefined) break;
    if (ids[index] === selectedId) selected = { x, width, previousX };
    previousX = x;
    x += width;
  }
  // v2 cart/tabs.tsx: on the blank cart + sits past the last tab, so the row scrolls to its end; otherwise the open tab
  // is centred, and on a phone the row starts at a tab's start.
  const offset = fresh ? Math.max(0, contentWidth - viewportWidth)
    : selected && (compact ? leadingOffset(viewportWidth, contentWidth, selected.x, selected.width, selected.previousX)
      : centredOffset(viewportWidth, contentWidth, selected.x, selected.width));
  const previousSelected = useRef(selectedId);
  // v2 cart/tabs.tsx: the selection and the layout together drive the scroll, on first layout and on every change of selection.
  useEffect(() => {
    // The till holds an empty sale for a moment between two orders. Scrolling to its place and then, within 150 ms, to the picked
    // order leaves Chrome's strip part of the way, so it scrolls once, at the end.
    if (switching) return;
    if (previousSelected.current !== selectedId) dragged.current = false;
    previousSelected.current = selectedId;
    if (dragged.current) return;
    // Before the return below, where v2 arms it only to scroll: a changed layout can make the browser move the row itself.
    trackProgrammatic();
    if (!overflow || viewportWidth <= 0 || offset === undefined) return;
    scrollRef.current?.scrollTo({ x: offset, animated: settled.current && !reducedMotion });
    settled.current = true;
  }, [selectedId, offset, contentWidth, viewportWidth, overflow, reducedMotion, switching]);

  async function run(action: () => Promise<string | null>) {
    // The ref stops a second tap in the same frame; busy disables the cells until the action settles.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = await action();
      if (typeof result === 'string') onError(result);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  // v2 cart/tabs.tsx step: ←/→ move the open cart along the strip, + last; past either end is nowhere; run refuses one mid-action.
  // Tally's select and park resolve once the cart has changed, so the focus is pending from then (v2 focusPending).
  const focusPending = useRef(false);
  const focusOpen = (open: boolean) => (node: unknown) => {
    if (!open || !node || !focusPending.current) return;
    focusPending.current = false;
    (node as HTMLElement).focus?.({ preventScroll: true });
  };
  // v2 cart/tabs.tsx:156-161 closeList: the list closing hands focus back to the open cart's tab, or + on the blank cart.
  const wasListOpen = useRef(listOpen);
  if (wasListOpen.current !== listOpen) { if (!listOpen) focusPending.current = true; wasListOpen.current = listOpen; }
  function step(delta: number) {
    const at = (fresh ? ids.length : ids.indexOf(current.id)) + delta;
    if (at < 0 || at > ids.length) return;
    const action = at === ids.length ? onNew : () => onSelect(sorted[at]!.id);
    void run(async () => { const result = await action(); focusPending.current = true; return result; });
  }
  // The arrows step from any tab, + included; the count cell is a button with keys of its own (v2, web only).
  const stripKeys: { onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void } = Platform.OS === 'web' ? { onKeyDown: event => {
    if ((event.target as HTMLElement).getAttribute?.('role') !== 'tab' || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.defaultPrevented) return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  } } : {};
  function tab(sale: OpenOrderTabsParked | OpenOrderTabsCurrent, selected: boolean, onPress?: () => void, parkedAt?: string, saleCurrency = currency) {
    const { id, totalMinor } = sale;
    const money = (amount: number) => formatMoney({ amount, currency: saleCurrency }, locale) ?? plainMoney({ amount, currency: saleCurrency });
    const mark = paidMark(sale, money);
    // The age runs from when the cart was first parked (v2 TabContent: date created); a cart never parked has no start time, so it shows no age.
    const delta = parkedAt === undefined ? NaN : nowMs - Date.parse(parkedAt);
    const stale = delta >= STALE_AFTER_MS;
    return (
      <Pressable key={id} testID={`open-order-tab-${id}`} role="tab" aria-selected={selected} disabled={busy} onPress={onPress} ref={focusOpen(selected)}
        onLayout={({ nativeEvent: { layout: { width } } }) => setWidths(was => {
          if (was.get(id) === width) return was;
          const live = new Set(ids);
          return new Map([...was].filter(([key]) => live.has(key))).set(id, width);
        })}
        style={{ minWidth: TAB_MIN }}
        className={`h-full justify-center border-b-2 px-3 web:hover:bg-accent active:bg-accent ${selected ? 'border-primary' : 'border-transparent'}`}>
        <View testID={`open-order-tab-${id}-content`} className={compact ? 'items-center gap-1' : undefined}
          style={{ flexDirection: compact ? 'row' : 'column' }}>
          <Text testID={`open-order-tab-${id}-who`} numberOfLines={1}
            className={`max-w-52 ${selected ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'}`}>{who(sale.customer?.name)}</Text>
          {!mark ? <Text testID={`open-order-tab-${id}-amount`} numberOfLines={1} className="text-muted-foreground tabular-nums">
            {money(totalMinor)}
            {/* Only the age carries the warning tone; the separator stays muted (v2 TabContent). */}
            {stale ? <>{' · '}<Text testID={`open-order-tab-${id}-age`} className="font-semibold text-warning-text">
              {`${Math.round(delta / HOUR_MS)} h`}
            </Text></> : null}
          </Text> : selected ? (
            compact ? null : <Text testID={`open-order-status-${id}`} numberOfLines={1} className="text-muted-foreground tabular-nums">{mark.label}</Text>
          ) : (
            <View className="tabular-nums">
              <StatusBadge testID={`open-order-chip-${id}`} label={compact ? '' : mark.label} accessibilityLabel={mark.label} variant={mark.variant} />
            </View>
          )}
        </View>
      </Pressable>
    );
  }

  return (
    <View testID="open-order-strip" role="tablist" className="h-13 flex-row items-stretch border-t border-border bg-card"
      onLayout={({ nativeEvent: { layout } }) => setStripWidth(layout.width)} {...stripKeys as ViewProps}>
      {overflow ? (
        <Pressable testID="open-orders-count" role="button" accessibilityLabel={`${openCount} open`} aria-expanded={listOpen} onPress={() => onOpenList?.()}
          className="h-full min-w-14 flex-row items-center justify-center gap-1 border-r border-border px-2.5 web:hover:bg-accent active:bg-accent">
          <Text className="rounded-full bg-muted px-2 text-sm font-medium text-muted-foreground tabular-nums">{String(openCount)}</Text>
          {/* The list rises over the cart from the strip at its foot, and falls back to it. */}
          {listOpen
            ? <ChevronDownIcon testID="open-orders-chevron-down" size={16} className="text-muted-foreground" />
            : <ChevronUpIcon testID="open-orders-chevron-up" size={16} className="text-muted-foreground" />}
        </Pressable>
      ) : null}
      <ScrollView ref={scrollRef} testID="open-order-scroll" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" className="min-w-0 flex-1"
        onLayout={({ nativeEvent: { layout } }) => setViewportWidth(layout.width)}
        onContentSizeChange={width => setContentWidth(width)}
        onScrollBeginDrag={() => { dragged.current = true; }} onMomentumScrollEnd={endProgrammatic} scrollEventThrottle={16}
        // The browser sends no onScrollBeginDrag: there a scroll event that is not the strip's own is the cashier's.
        // Sizes React has not been told yet mean the browser moved the row for a new layout: the effect above follows it (1 px: rounding).
        onScroll={Platform.OS === 'web' ? ({ nativeEvent: { contentSize, layoutMeasurement } }) => {
          if (programmatic.current !== undefined) trackProgrammatic();
          else if (Math.abs(contentSize.width - contentWidth) <= 1 && Math.abs(layoutMeasurement.width - viewportWidth) <= 1) dragged.current = true;
        } : undefined}>
        {sorted.map(cart => cart ? tab(cart, false, () => void run(() => onSelect(cart.id)), cart.parkedAt, cart.currency)
          : tab(current, true, undefined, currentOpenedAt))}
      </ScrollView>
      <Pressable testID="new-order-tab" role="tab" aria-selected={fresh} accessibilityLabel="New order" disabled={busy} ref={focusOpen(fresh)}
        // v2 cart/tabs.tsx:438-445: + always closes the list; on the blank cart there is nothing to park, but what it holds is cleared, or named when it stays.
        onPress={() => { if (fresh && !holdsSomething(current)) { if (listOpen) onOpenList?.(); } else void run(onNew); }}
        className={`h-full flex-row items-center justify-center gap-1.5 px-3 web:hover:bg-accent active:bg-accent ${fresh ? 'border-b-2 border-primary' : ''}`}>
        <Text className={`text-lg ${fresh ? 'text-primary' : ''}`}>+</Text>
        {fresh ? <Text testID="new-order-tab-label" className="font-semibold">New</Text> : null}
      </Pressable>
    </View>
  );
}
