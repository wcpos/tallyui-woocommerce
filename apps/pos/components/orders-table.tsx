import { useLayoutEffect, useRef, type JSX, type KeyboardEvent, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, View, useWindowDimensions, type ViewProps } from 'react-native';
import { Path, Polyline } from 'react-native-svg';
import { createSvgIcon, GlobeIcon, HelpIcon, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text, Tooltip, TooltipContent, TooltipTrigger, WordpressIcon } from '@tallyui/components';
import type { OrderSort, StoreOrder } from '@tallyui/core';
import { useStoreMoney } from '../lib/money/store-money';
import { useStoreZone } from '../lib/sale/store-settings-context';
import type { PosOrder } from '@tallyui/pos';
import type { AreaColumn } from '../lib/area-columns';
import { cashierNameFor, type CashierName } from '../lib/auth/cashier-name';
import { NARROW_WIDTH } from '../lib/layout/wide';
import { usePointer } from '../lib/layout/pointer';
import { useNearEnd } from '../lib/near-end';
import { DEFAULT_ORDERS_SORT, orderRowCells, orderTableItems, sortableOrderFields, type OrderRowCells, type OrderSortField, type OrdersSort, type OrderTableItem, type OrderTableRow, type OrderTone } from '../lib/orders/order-days';
import { createdViaLabel } from '../lib/orders/order-identity';
import { useRowKeyboard } from '../lib/orders/use-row-keyboard';
import { ariaSort } from '../lib/table-sort';
import { BAR } from './customers-screen';
import { NoteIcon, ReceiptIcon, RegisterIcon } from './icons';
import { useResizableHeads } from './resizable-heads';
import { SortHead } from './sort-head';
import { CaptionRowInset, TableCount, TableSurface } from './table-surface';

const ChevronRightIcon = createSvgIcon('ChevronRightIcon', () => <Polyline points="9 18 15 12 9 6" />);
// v2's SortIcon for a descending sort (components sort-icon/index.tsx:19, `chevronDown`): the tabler glyph,
// icon/components/tabler/chevronDown.tsx.
const SortDownIcon = createSvgIcon('SortDownIcon', () => <Path d="m6 9 6 6 6-6" />);
// v2's orders column aligns (ui-settings/initial-settings.json:388): the number is centred, header and cell
// (data-table/header.tsx:37, column-style.ts:22); the total stays right.
const ALIGN: Partial<Record<OrdersColumnId, string>> = { number: 'items-center', customer_note: 'items-center', created_via: 'items-center', total: 'items-end', receipt: 'items-center' };
// The columns that hold one icon: 46 px wide, all of it for the icon, with a head that is named but draws no text and is not resized.
const ICON_COLUMNS: readonly OrdersColumnId[] = ['customer_note', 'created_via', 'receipt'];
const ICON_CELL = 'w-[46px] flex-none px-0';
// v2's orders flex (initial-settings.json:381): Status takes 1.6, an address 2 and Cashier 1.4, head and cells alike;
// the rest keep the default 1 from TableHead's and TableCell's own `flex-1`. Three have a least width, so that
// their cells break no word with the default columns: 100 px holds "Completed" beside its dot and "Wed 30 Dec ·" above
// the time, 60 px "Cash". The other dates have none: with all fifteen columns on, the least widths and the padding
// already come to 670 px, and in a window narrower than that the open arrow is cut off.
const FLEX: Partial<Record<OrdersColumnId, string>> = { status: 'flex-[1.6] min-w-[100px]', billing: 'flex-[2]', shipping: 'flex-[2]', customer_note: ICON_CELL,
  date_created_gmt: 'min-w-[100px]', created_via: ICON_CELL, cashier: 'flex-[1.4]', payment_method: 'min-w-[60px]', receipt: ICON_CELL };
// v2's body cell (components/src/table/index.tsx:129, `flex-col justify-center px-3 py-1.5`): every cell centres its
// content on the row, as the 32 px chip already sat. The row is v2's order row: its list sizes one at 56
// (orders/index.tsx:203 `estimatedItemSize`) under the row's 1 px rule (data-table/rows.tsx:116 `border-b`), the
// demo's 57; TallyUI's cell `py-4` made 64.
const CELL = 'justify-center px-3 py-1.5';
const ROW = 'min-h-[57px]';
// v2's SYNCING_SKELETON_ROWS (data-table/index.tsx:199-202): the rows an empty list shows while it loads.
const SKELETON_ROWS = Array.from({ length: 5 }, (_, i) => i);
// v2's status dots (packages/components/src/lib/tone.ts) in this theme's tokens.
const TONE_DOT: Record<OrderTone, string> = {
  ok: 'bg-success', info: 'bg-info', warning: 'bg-warning', bad: 'bg-destructive', muted: 'bg-muted-foreground', default: 'bg-primary',
};
// v2's created-via icons (components/order/created-via.tsx); any other word is the question mark. The app has no WCPOS
// mark, so the register stands for the till.
const VIA_ICON: Record<string, typeof HelpIcon> = { 'woocommerce-pos': RegisterIcon, admin: WordpressIcon, checkout: GlobeIcon };
export type OrdersColumnId = 'status' | 'number' | 'customer_id' | 'billing' | 'shipping' | 'customer_note' | 'date_created_gmt' | 'date_modified_gmt'
  | 'date_completed_gmt' | 'date_paid_gmt' | 'created_via' | 'cashier' | 'payment_method' | 'total' | 'receipt';
// v2's default orders columns (ui-settings/initial-settings.json `orders.columns`), in its order, with v2's keys, its
// `show` and its labels (use-ui-label.ts). Only Register is left out, because every sale this app rings leaves it blank.
export const ORDERS_COLUMNS: readonly AreaColumn<OrdersColumnId>[] = [
  { id: 'status', label: 'Status', visible: true },
  { id: 'number', label: 'Order Number', visible: true },
  { id: 'customer_id', label: 'Customer', visible: true },
  { id: 'billing', label: 'Billing Address', visible: true },
  { id: 'shipping', label: 'Shipping Address', visible: false },
  { id: 'customer_note', label: 'Customer note', visible: true },
  { id: 'date_created_gmt', label: 'Date Created', visible: true },
  { id: 'date_modified_gmt', label: 'Date Modified', visible: false },
  { id: 'date_completed_gmt', label: 'Date Completed', visible: false },
  { id: 'date_paid_gmt', label: 'Date paid', visible: false },
  { id: 'created_via', label: 'Created Via', visible: true },
  { id: 'cashier', label: 'Cashier', visible: true },
  { id: 'payment_method', label: 'Payment Method', visible: true },
  // v2's Total carries one display line, the payment title, off by default (initial-settings.json:466-475).
  { id: 'total', label: 'Total', visible: true, display: [{ id: 'payment_method', label: 'Payment Method', visible: false }] },
  { id: 'receipt', label: 'Receipt', visible: false },
];
const DEFAULT_COLUMNS = ORDERS_COLUMNS.filter(column => column.visible).map(column => column.id);

export function useOrdersResize(visible: readonly OrdersColumnId[]) {
  const columns = visible.flatMap(id => ORDERS_COLUMNS.filter(column => column.id === id));
  const resize = useResizableHeads(columns.map(({ id }) => id).filter(id => !ICON_COLUMNS.includes(id)));
  return { columns, resize };
}

/** The status cell's tone dot and label (v2 cells/status.tsx), in the table and on the phone row. */
function OrderStatus({ cells }: { cells: OrderRowCells }) {
  return <View className="flex-row items-center gap-1.5">
    <View className={`size-2 rounded-full ${TONE_DOT[cells.tone]}`} />
    <Text className="text-sm text-foreground">{cells.statusLabel}</Text>
  </View>;
}

/** v2's OrderTotal (orders/cells/total.tsx:30-56): the total, then any refunds as a negative line in the bad tone
 *  (this theme's destructive), in the table's Total cell and on the phone row (orders/row.tsx:34-37); then, when the
 *  table's Payment Method display line is on, the payment title in v2's `key` rank (text/ladder.ts:14). */
function OrderTotal({ cells, orderId, testID, payment }: { cells: OrderRowCells; orderId: string; testID?: string; payment?: string }) {
  return <>
    <Text testID={testID} className="text-right tabular-nums">{cells.total}</Text>
    {cells.refunds ? <Text testID={`order-total-refunds-${orderId}`} className="text-right text-sm tabular-nums text-destructive">{cells.refunds}</Text> : null}
    {payment ? <Text testID={`order-total-payment-${orderId}`} className="text-right text-sm text-muted-foreground">{payment}</Text> : null}
  </>;
}

/** A muted icon named by `label`, with `tip` in its tooltip. An image, not a control: no tab stop of its own, and the row keeps its keys. */
function TipIcon({ icon: Icon, label, tip = label }: { icon: typeof HelpIcon; label: string; tip?: string }) {
  return <Tooltip delayDuration={150}>
    <TooltipTrigger role="img" accessibilityLabel={label} tabIndex={-1}><Icon size={16} className="text-muted-foreground" /></TooltipTrigger>
    <TooltipContent><Text>{tip}</Text></TooltipContent>
  </Tooltip>;
}

/** Whether a customer note shows something: spaces and invisible characters alone are none. */
const noteShows = (note: string | undefined): note is string => !!note && /[^\s\p{Cc}\p{Cf}]/u.test(note);

/** The wide table's cell taps: the filters (v2 setFilter through the table's actions) and the order's receipt. */
type CellTaps = { onReceipt?(row: OrderTableRow): void; onFilterStatus?(status: string): void; onFilterCustomer?(id: string, name: string): void; onFilterCashier?(id: string, name: string): void };

function orderCell(id: OrdersColumnId, cells: ReturnType<typeof orderRowCells>, rowId: string, row: OrderTableRow, taps: CellTaps, showPayment: boolean, cashiers: readonly CashierName[], style: ViewProps['style']): JSX.Element {
  const { onReceipt, onFilterStatus, onFilterCustomer, onFilterCashier } = taps;
  const chip = 'h-8 max-w-full flex-row items-center self-start rounded-full border border-border px-2.5';
  const chipText = 'shrink text-sm font-normal text-foreground';
  const name = <Text testID={`${rowId}-customer`} numberOfLines={1} className={chipText}>{cells.customer}</Text>;
  switch (id) {
    // v2's status-filter-cell.tsx:24-32: pressed, it filters to the row's own Woo status. A local row's status is its
    // sync state, which is no Woo status, so it stays plain. A Pressable stops Enter's propagation (react-native-web
    // PressResponder), so Enter on either cell never reaches the table's open-the-row key.
    case 'status': return <TableCell key={id} style={style} testID={`${rowId}-status`} className={`${CELL} ${FLEX.status}`}>
      {onFilterStatus && row.kind === 'store' ? <Pressable accessibilityRole="button" accessibilityLabel={cells.statusLabel}
        testID={`${rowId}-status-filter`} className="self-start" onPress={() => onFilterStatus(row.order.status)}>
        <OrderStatus cells={cells} />
      </Pressable> : <OrderStatus cells={cells} />}
    </TableCell>;
    case 'number': return <TableCell key={id} style={style} testID={`${rowId}-number`} className={`${CELL} ${ALIGN.number}`}><Text>{cells.number}</Text></TableCell>;
    // v2's Customer cell (components/order/customer.tsx:32) is a `size="sm"` Chip with no avatar: h-8 (32 px), px-2.5,
    // and a one-line text-sm (13 px) label (components chip/index.tsx:125, 158). Pressed, it filters to the customer
    // (customer.tsx:39); a guest has no id, v2's customer_id 0.
    case 'customer_id': return <TableCell key={id} style={style} className={CELL}>
      {onFilterCustomer ? <Pressable accessibilityRole="button" testID={`${rowId}-customer-chip`} className={`${chip} web:hover:bg-accent`}
        onPress={() => onFilterCustomer(row.order.customer?.id ?? '0', cells.customer)}>{name}</Pressable>
        : <View testID={`${rowId}-customer-chip`} className={chip}>{name}</View>}
    </TableCell>;
    // v2's cells/address.tsx: the address without the name, which the Customer cell has.
    case 'billing':
    case 'shipping': return <TableCell key={id} style={style} testID={`${rowId}-${id}`} className={`${CELL} ${FLEX[id]}`}>
      {cells[id]?.map((line, i) => <Text key={i}>{line}</Text>)}
    </TableCell>;
    // v2's cells/note.tsx, only for a note that shows something.
    case 'customer_note': return <TableCell key={id} testID={`${rowId}-note`} className={`${CELL} ${FLEX[id]} ${ALIGN[id]}`}>
      {noteShows(cells.note) ? <TipIcon icon={NoteIcon} label={`Customer note: ${cells.note}`} tip={cells.note} /> : null}
    </TableCell>;
    case 'date_created_gmt': return <TableCell key={id} style={style} testID={`${rowId}-date`} className={`${CELL} ${FLEX[id]}`}><Text>{cells.date}</Text></TableCell>;
    case 'date_modified_gmt': return <TableCell key={id} style={style} testID={`${rowId}-date-modified`} className={CELL}><Text>{cells.dateModified}</Text></TableCell>;
    case 'date_completed_gmt': return <TableCell key={id} style={style} testID={`${rowId}-date-completed`} className={CELL}><Text>{cells.dateCompleted}</Text></TableCell>;
    case 'date_paid_gmt': return <TableCell key={id} style={style} testID={`${rowId}-date-paid`} className={CELL}><Text>{cells.datePaid}</Text></TableCell>;
    // v2's Created Via cell: a muted icon with its word in a tooltip, and no filter. A till sale is this till's own.
    case 'created_via': {
      const via = row.kind === 'store' ? row.order.createdVia : 'woocommerce-pos';
      const label = createdViaLabel(via);
      const Icon = (via && Object.hasOwn(VIA_ICON, via) && VIA_ICON[via]) || HelpIcon;
      return <TableCell key={id} testID={`${rowId}-created-via`} className={`${CELL} ${FLEX.created_via} ${ALIGN.created_via}`}>
        <TipIcon icon={Icon} label={label} />
      </TableCell>;
    }
    // v2's Cashier cell (order/cashier.tsx): the Customer cell's chip, read-only for a cashier who may not see others'
    // sales (no `onFilterCashier`); a web or admin order has no cashier and no chip.
    case 'cashier': {
      const cashierId = String((row.kind === 'store' ? row.order.cashierId : row.order.cashierRef) || '0');
      const cashier = cashierNameFor(cashiers, cashierId);
      const text = <Text numberOfLines={1} className={chipText}>{cashier}</Text>;
      return <TableCell key={id} style={style} testID={`${rowId}-cashier`} className={`${CELL} ${FLEX.cashier}`}>
        {cashierId === '0' ? null : onFilterCashier ? <Pressable accessibilityRole="button" testID={`${rowId}-cashier-chip`}
          className={`${chip} web:hover:bg-accent`} onPress={() => onFilterCashier(cashierId, cashier)}>{text}</Pressable>
          : <View testID={`${rowId}-cashier-chip`} className={chip}>{text}</View>}
      </TableCell>;
    }
    case 'payment_method': return <TableCell key={id} style={style} testID={`${rowId}-payment`} className={`${CELL} ${FLEX[id]}`}><Text>{cells.payment}</Text></TableCell>;
    case 'total': return <TableCell key={id} style={style} testID={`${rowId}-total`} className={`${CELL} ${ALIGN.total}`}><OrderTotal cells={cells} orderId={row.order.id} payment={showPayment ? cells.payment : undefined} /></TableCell>;
    // v2's cells/receipt.tsx: the receipt at once, for an order the store has.
    case 'receipt': return <TableCell key={id} testID={`${rowId}-receipt`} className={`${CELL} ${FLEX[id]} ${ALIGN[id]}`}>
      {onReceipt && (row.kind === 'store' || row.order.serverRefs?.orderId) ? <Pressable accessibilityRole="button" accessibilityLabel="Receipt"
        testID={`${rowId}-receipt-open`} onPress={() => onReceipt(row)} className="size-9 items-center justify-center rounded-md web:hover:bg-accent">
        <ReceiptIcon size={16} />
      </Pressable> : null}
    </TableCell>;
  }
}

// v2 orders/row.tsx:15-65 and index.tsx:241-242: the phone row ignores `visible` (the column choice)
// because v2's phone row is fixed. TallyUI has no ListRow, so this row carries v2 ListRow's classes
// (list-row/index.tsx:52-63).
function OrderPhoneRow({ item, cells, prefix, phone, onOpen }: {
  item: OrderTableRow; cells: OrderRowCells; prefix: 'history' | 'order'; phone: boolean; onOpen(row: OrderTableRow): void;
}) {
  const rowId = `${prefix}-${item.order.id}`;
  // v2 orders/row.tsx:56: a phone shows the day alone, a touch tablet the day and the time.
  const date = phone ? cells.day : cells.date;
  return <Pressable accessibilityRole="button" testID={`${prefix}-row-${item.order.id}`} onPress={() => onOpen(item)}
    className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2 active:bg-accent web:hover:bg-accent">
    <View className="min-w-0 flex-1 gap-1">
      <View className="flex-row items-center gap-1">
        <Text testID={`${rowId}-number`}>#{cells.number}</Text>
        <Text testID={`${rowId}-customer`} numberOfLines={1} className="min-w-0 shrink">· {cells.customer}</Text>
        {/* v2 orders/row.tsx:49. No TipIcon: its tooltip trigger would take the row's press. */}
        {noteShows(cells.note) ? <View testID={`${rowId}-note`} role="img" accessibilityLabel={`Customer note: ${cells.note}`} className="shrink-0">
          <NoteIcon size={16} className="text-muted-foreground" />
        </View> : null}
      </View>
      <View className="flex-row items-center gap-1">
        <View testID={`${rowId}-status`}><OrderStatus cells={cells} /></View>
        {date ? <Text testID={`${rowId}-date`} numberOfLines={1} className="min-w-0 shrink text-sm text-muted-foreground">· {date}</Text> : null}
        {cells.payment ? <Text testID={`${rowId}-payment`} numberOfLines={1} className="min-w-0 shrink text-sm text-muted-foreground">· {cells.payment}</Text> : null}
      </View>
    </View>
    <View className="items-end"><OrderTotal testID={`${rowId}-total`} cells={cells} orderId={item.order.id} /></View>
    <ChevronRightIcon size={16} className="text-muted-foreground" />
  </Pressable>;
}

function KeyboardRow({ index, keyboard, testID, children }: {
  index: number; keyboard: ReturnType<typeof useRowKeyboard>; testID: string; children: ReactNode;
}) {
  const focused = keyboard.focusIndex === index;
  const webProps: ViewProps = Platform.OS === 'web' ? {
    tabIndex: focused ? 0 : -1, onFocus: () => keyboard.focusFrom(index),
  } : {};
  return <View testID={testID} ref={node => keyboard.focusRow(index, node)} {...webProps}
    className={focused && keyboard.ring ? 'web:outline-2 web:outline-primary web:-outline-offset-2' : undefined}>
    {children}
  </View>;
}

function dayHeadingView(item: Extract<OrderTableItem, { type: 'day' }>) {
  return (
    <View key={item.id} testID={`orders-day-heading-${item.day}`} className="h-7 justify-center border-b border-border bg-background px-3">
      <Text className="text-xs uppercase tracking-wide text-muted-foreground">{item.label}</Text>
    </View>
  );
}

/** v2's DataTableHeader (data-table/header.tsx:62-79): the sorted column shows its SortIcon after the label, and a head
 *  the store sorts both ways is pressed (sort-head.tsx). Where the store does not sort by date the list is newest first
 *  (v2's default, initial-settings.json:376-377), and the chevron on Date Created is a static down. */
function headCell({ id, label }: AreaColumn<OrdersColumnId>, resize: ReturnType<typeof useResizableHeads>, sort: OrdersSort, fields: readonly OrdersColumnId[], onSort?: (field: OrderSortField) => void): JSX.Element {
  // The predicate also holds every sort field to a column's id.
  const sortable = (column: OrdersColumnId): column is OrderSortField => fields.includes(column);
  // v2's `hideLabel`: the 46 px head is named but draws no text.
  if (ICON_COLUMNS.includes(id)) return <TableHead key={id} testID={`orders-head-${id}`} accessibilityLabel={label} className={FLEX[id]} />;
  const pressed = onSort && sortable(id) ? () => onSort(id) : undefined;
  if (pressed || id !== 'date_created_gmt' || sort.field !== id) {
    return <TableHead key={id} testID={`orders-head-${id}`} {...resize.head(id, label)} {...(pressed && ariaSort(sort, id))} className={['px-3', ALIGN[id], FLEX[id]].filter(Boolean).join(' ')}>
      {pressed ? <SortHead id={id} label={label} sort={sort} onSort={pressed} chevronTestID="orders-sort-chevron" /> : <Text>{label}</Text>}
      {resize.handle('orders', id, label)}
    </TableHead>;
  }
  return <TableHead key={id} testID={`orders-head-${id}`} {...resize.head(id, label)} {...ariaSort({ field: id, direction: 'desc' }, id)} className={`px-3 ${FLEX[id]}`}>
    <View testID={`data-table-sort-${id}-desc`} className="max-w-full flex-row items-center gap-1">
      <Text numberOfLines={1} className="shrink">{label}</Text>
      <SortDownIcon testID="orders-sort-chevron" size={14} strokeWidth={1.5} className="text-foreground" />
    </View>
    {resize.handle('orders', id, label)}
  </TableHead>;
}

/** v2's orders table (screens/main/orders/index.tsx): grouped by day while it is sorted by date; the chevron opens the order. */
export function OrdersTable({ local, store, last = [], sort = DEFAULT_ORDERS_SORT, sorts = [], onSort, onOpen, onEndReached, list, footer, active = false, onSync, now = () => new Date(), visible = DEFAULT_COLUMNS, resize: screenResize, total = null, placeholder = false, showPayment = false, cashiers = [], ...taps }: CellTaps & {
  resize?: ReturnType<typeof useOrdersResize>;
  /** The cashiers this till can name; any other reads "Cashier #7". */
  cashiers?: readonly CashierName[];
  /** Total's Payment Method display line is on: the table's Total cell shows the payment title (v2 cells/total.tsx:25). */
  showPayment?: boolean;
  /** No rows yet while the first page loads: v2's syncing rows (data-table/index.tsx:400-409). */
  placeholder?: boolean;
  /** The store's count of every order the query matches; null when it gives none. */
  total?: number | null;
  /** The columns the Orders display options leave on, in the order they are drawn; an unknown id is ignored. The open chevron always shows. */
  visible?: readonly OrdersColumnId[];
  /** The store's list is loading: the sync button turns. */
  active?: boolean;
  /** Reloads the store's first page (the footer's sync button). */
  onSync?(): void;
  local: readonly PosOrder[];
  /** In the order the store gave them, which every sort but the one by date keeps. */
  store: readonly StoreOrder[];
  /** This till's sales that stand after the store's rows: its whole list came without them. */
  last?: readonly PosOrder[];
  sort?: OrdersSort;
  /** The sorts the store takes: a head is pressed only when its own is there in both directions. */
  sorts?: readonly OrderSort[];
  onSort?(field: OrderSortField): void;
  onOpen(row: OrderTableRow): void;
  /** The list is within 10% of its end, or its rows do not fill it: once per content height. */
  onEndReached?(): void;
  list?: number; // Names the store's first page: a new one starts at the top of the same mounted list.
  footer?: ReactNode;
  now?: () => Date;
}) {
  const scroll = useRef<ScrollView>(null);
  const nearEnd = useNearEnd(onEndReached, list);
  useLayoutEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [list]);
  const { width } = useWindowDimensions();
  // v2 picks the row by pointer (list-frame/index.tsx:158): a touch tablet gets the touch rows; a narrow mouse window keeps them too.
  const pointer = usePointer();
  const touchRows = width < NARROW_WIDTH || pointer === 'coarse';
  const today = now();
  const storeMoney = useStoreMoney();
  const zone = useStoreZone();
  const items = orderTableItems(local, store, today, zone, sort, last);
  const sortFields = sortableOrderFields(sorts);
  const rows = items.filter(item => item.type === 'order');
  // Sorted by date every local row counts as not on the store yet; in any other sort only one that is not synced.
  const extra = rows.filter(row => row.kind === 'local' && (sort.field === 'date_created_gmt' || row.order.syncStatus !== 'applied')).length;
  const counted = total === null ? null : Math.max(total + extra, sort.field === 'date_created_gmt' ? 0 : rows.length);
  const ids = rows.map(row => row.id);
  // On web the row's focus() already scrolls it into view inside the ScrollView (the browser's default
  // focus scroll), so the list needs no scroll call.
  const keyboard = useRowKeyboard(ids, id => { const row = rows.find(r => r.id === id); if (row) onOpen(row); }, () => {});
  const webProps: ViewProps & { onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void } = Platform.OS === 'web'
    ? { tabIndex: 0, onKeyDown: keyboard.onKeyDown } : {};
  const tableResize = useOrdersResize(screenResize ? [] : visible);
  const { columns, resize } = screenResize ?? tableResize;
  // One tree with and without rows: a pressed head keeps its element, and the focus, while the list loads.
  return (
    <View {...placeholder && { testID: 'orders-loading', 'aria-busy': true, accessibilityLabel: 'Loading…' }} className="min-h-0 flex-1">
      <TableSurface testID="orders-table-surface">
        <ScrollView ref={scroll} testID="orders-scroll" className="flex-1" {...nearEnd}>
          <View testID="orders-keyboard" {...webProps as ViewProps}>
          {touchRows ? <View testID="orders-rows" className="min-h-px">
            {placeholder && SKELETON_ROWS.map(i => (
              <View key={i} testID={`orders-skeleton-row-${i}`} className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2">
                <View className="flex-1 gap-1"><View className={BAR} /><View className="h-5 w-1/2 rounded-lg bg-muted" /></View>
                <View className="h-5 w-16 rounded-lg bg-muted" />
              </View>
            ))}
            {items.map(item => item.type === 'day' ? dayHeadingView(item) : (
              <KeyboardRow key={item.id} index={ids.indexOf(item.id)} keyboard={keyboard} testID={`${item.kind === 'store' ? 'history' : 'order'}-keyrow-${item.order.id}`}>
              <OrderPhoneRow item={item} cells={orderRowCells(item, today, storeMoney, zone)}
                prefix={item.kind === 'store' ? 'history' : 'order'} phone={width < NARROW_WIDTH} onOpen={onOpen} />
              </KeyboardRow>
            ))}
          </View> : (
          <Table testID="orders-table" className={resize.className}>
            <TableHeader>
              <TableRow>
                {columns.map(column => headCell(column, resize, sort, sortFields, onSort))}
                <TableHead className="w-14 flex-none" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {placeholder && SKELETON_ROWS.map(i => <TableRow key={i} testID={`orders-skeleton-row-${i}`} className={ROW}>
                {columns.map(({ id }) => <TableCell key={id} style={resize.style(id)} className={[CELL, FLEX[id]].filter(Boolean).join(' ')}><View className={BAR} /></TableCell>)}
                <TableCell className="w-14 flex-none" />
              </TableRow>)}
              {items.map(item => {
                if (item.type === 'day') return dayHeadingView(item);
                const cells = orderRowCells(item, today, storeMoney, zone);
                const prefix = item.kind === 'store' ? 'history' : 'order';
                return (
                  <KeyboardRow key={item.id} index={ids.indexOf(item.id)} keyboard={keyboard} testID={`${prefix}-keyrow-${item.order.id}`}>
                  <TableRow testID={`${prefix}-row-${item.order.id}`} className={ROW}>
                    {columns.map(({ id }) => orderCell(id, cells, `${prefix}-${item.order.id}`, item, taps, showPayment, cashiers, resize.style(id)))}
                    <TableCell className="w-14 flex-none items-center justify-center px-0 py-0">
                      <Pressable accessibilityRole="button" accessibilityLabel="Open order" testID={`${prefix}-open-${item.order.id}`}
                        onPress={() => onOpen(item)} className="size-9 items-center justify-center rounded-md web:hover:bg-accent">
                        <ChevronRightIcon size={16} />
                      </Pressable>
                    </TableCell>
                  </TableRow>
                  </KeyboardRow>
                );
              })}
            </TableBody>
          </Table>
          )}
          </View>
          {footer ? <View className="gap-3 p-3">{footer}</View> : null}
        </ScrollView>
      </TableSurface>
      <CaptionRowInset>
        <TableCount shown={rows.length} total={counted} active={active} onSync={onSync} />
      </CaptionRowInset>
    </View>
  );
}
