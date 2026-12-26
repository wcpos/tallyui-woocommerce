import { useRef, type JSX, type KeyboardEvent, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, View, useWindowDimensions, type ViewProps } from 'react-native';
import { Path, Polyline } from 'react-native-svg';
import { createSvgIcon, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '@tallyui/components';
import { type StoreOrder } from '@tallyui/core';
import { useStoreMoney } from '../lib/money/store-money';
import type { PosOrder } from '@tallyui/pos';
import type { AreaColumn } from '../lib/area-columns';
import { NARROW_WIDTH } from '../lib/layout/wide';
import { usePointer } from '../lib/layout/pointer';
import { orderRowCells, orderTableItems, type OrderRowCells, type OrderTableItem, type OrderTableRow, type OrderTone } from '../lib/orders/order-days';
import { useRowKeyboard } from '../lib/orders/use-row-keyboard';
import { BAR } from './customers-screen';
import { CaptionRowInset, TableCount, TableSurface } from './table-surface';

const ChevronRightIcon = createSvgIcon('ChevronRightIcon', () => <Polyline points="9 18 15 12 9 6" />);
// v2's SortIcon for a descending sort (components sort-icon/index.tsx:19, `chevronDown`): the tabler glyph,
// icon/components/tabler/chevronDown.tsx.
const SortDownIcon = createSvgIcon('SortDownIcon', () => <Path d="m6 9 6 6 6-6" />);
// v2's orders column aligns (ui-settings/initial-settings.json:388): the number is centred, header and cell
// (data-table/header.tsx:37, column-style.ts:22); the total stays right.
const ALIGN: Partial<Record<OrdersColumnId, string>> = { number: 'items-center', total: 'items-end' };
// v2's orders flex (initial-settings.json:381): Status takes 1.6, head and cells alike; the rest keep the default 1
// from TableHead's and TableCell's own `flex-1`.
const FLEX: Partial<Record<OrdersColumnId, string>> = { status: 'flex-[1.6]' };
// v2's body cell (components/src/table/index.tsx:129, `flex-col justify-center px-3 py-1.5`): every cell centres its
// content on the row, as the 32 px chip already sat. The row is v2's order row: its list sizes one at 56
// (orders/index.tsx:203 `estimatedItemSize`) under the row's 1 px rule (data-table/rows.tsx:116 `border-b`), the
// demo's 57; TallyUI's cell `py-4` made 64.
const CELL = 'justify-center py-1.5';
const ROW = 'min-h-[57px]';
// v2's SYNCING_SKELETON_ROWS (data-table/index.tsx:199-202): the rows an empty list shows while it loads.
const SKELETON_ROWS = Array.from({ length: 5 }, (_, i) => i);
// v2's status dots (packages/components/src/lib/tone.ts) in this theme's tokens.
const TONE_DOT: Record<OrderTone, string> = {
  ok: 'bg-success', info: 'bg-info', warning: 'bg-warning', bad: 'bg-destructive', muted: 'bg-muted-foreground', default: 'bg-primary',
};
export type OrdersColumnId = 'status' | 'number' | 'customer_id' | 'date_created_gmt' | 'payment_method' | 'total';
// v2's default orders columns that the connector can fill (ui-settings/initial-settings.json `orders.columns`), in its
// order, with v2's keys, its `show` and its labels (use-ui-label.ts). Billing, customer note, created via, cashier and
// the rest need fields the connector does not carry, so they are not offered.
export const ORDERS_COLUMNS: readonly AreaColumn<OrdersColumnId>[] = [
  { id: 'status', label: 'Status', visible: true },
  { id: 'number', label: 'Order Number', visible: true },
  { id: 'customer_id', label: 'Customer', visible: true },
  { id: 'date_created_gmt', label: 'Date Created', visible: true },
  { id: 'payment_method', label: 'Payment Method', visible: true },
  // v2's Total carries one display line, the payment title, off by default (initial-settings.json:466-475).
  { id: 'total', label: 'Total', visible: true, display: [{ id: 'payment_method', label: 'Payment Method', visible: false }] },
];
const ALL_COLUMNS = ORDERS_COLUMNS.map(column => column.id);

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

/** The wide table's filter taps (v2 setFilter through the table's actions). */
type CellFilters = { onFilterStatus?(status: string): void; onFilterCustomer?(id: string, name: string): void };

function orderCell(id: OrdersColumnId, cells: ReturnType<typeof orderRowCells>, rowId: string, row: OrderTableRow, filters: CellFilters, showPayment: boolean): JSX.Element {
  const { onFilterStatus, onFilterCustomer } = filters;
  const chip = 'h-8 max-w-full flex-row items-center self-start rounded-full border border-border px-2.5';
  const name = <Text testID={`${rowId}-customer`} numberOfLines={1} className="shrink text-sm font-normal text-foreground">{cells.customer}</Text>;
  switch (id) {
    // v2's status-filter-cell.tsx:24-32: pressed, it filters to the row's own Woo status. A local row's status is its
    // sync state, which is no Woo status, so it stays plain. A Pressable stops Enter's propagation (react-native-web
    // PressResponder), so Enter on either cell never reaches the table's open-the-row key.
    case 'status': return <TableCell key={id} testID={`${rowId}-status`} className={`${CELL} ${FLEX.status}`}>
      {onFilterStatus && row.kind === 'store' ? <Pressable accessibilityRole="button" accessibilityLabel={cells.statusLabel}
        testID={`${rowId}-status-filter`} className="self-start" onPress={() => onFilterStatus(row.order.status)}>
        <OrderStatus cells={cells} />
      </Pressable> : <OrderStatus cells={cells} />}
    </TableCell>;
    case 'number': return <TableCell key={id} testID={`${rowId}-number`} className={`${CELL} ${ALIGN.number}`}><Text>{cells.number}</Text></TableCell>;
    // v2's Customer cell (components/order/customer.tsx:32) is a `size="sm"` Chip with no avatar: h-8 (32 px), px-2.5,
    // and a one-line text-sm (13 px) label (components chip/index.tsx:125, 158). Pressed, it filters to the customer
    // (customer.tsx:39); a guest has no id, v2's customer_id 0.
    case 'customer_id': return <TableCell key={id} className={CELL}>
      {onFilterCustomer ? <Pressable accessibilityRole="button" testID={`${rowId}-customer-chip`} className={`${chip} web:hover:bg-accent`}
        onPress={() => onFilterCustomer(row.order.customer?.id ?? '0', cells.customer)}>{name}</Pressable>
        : <View testID={`${rowId}-customer-chip`} className={chip}>{name}</View>}
    </TableCell>;
    case 'date_created_gmt': return <TableCell key={id} testID={`${rowId}-date`} className={CELL}><Text>{cells.date}</Text></TableCell>;
    case 'payment_method': return <TableCell key={id} testID={`${rowId}-payment`} className={CELL}><Text>{cells.payment}</Text></TableCell>;
    case 'total': return <TableCell key={id} testID={`${rowId}-total`} className={`${CELL} ${ALIGN.total}`}><OrderTotal cells={cells} orderId={row.order.id} payment={showPayment ? cells.payment : undefined} /></TableCell>;
  }
}

// v2 orders/row.tsx:15-65 and index.tsx:241-242: the phone row ignores `visible` (the column choice)
// because v2's phone row is fixed. TallyUI has no ListRow, so this row carries v2 ListRow's classes
// (list-row/index.tsx:52-63).
function OrderPhoneRow({ item, cells, prefix, onOpen }: {
  item: OrderTableRow; cells: OrderRowCells; prefix: 'history' | 'order'; onOpen(row: OrderTableRow): void;
}) {
  const rowId = `${prefix}-${item.order.id}`;
  return <Pressable accessibilityRole="button" testID={`${prefix}-row-${item.order.id}`} onPress={() => onOpen(item)}
    className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2 active:bg-accent web:hover:bg-accent">
    <View className="min-w-0 flex-1 gap-1">
      <View className="flex-row items-center gap-1">
        <Text testID={`${rowId}-number`}>#{cells.number}</Text>
        <Text testID={`${rowId}-customer`} numberOfLines={1} className="min-w-0 shrink">· {cells.customer}</Text>
      </View>
      <View className="flex-row items-center gap-1">
        <View testID={`${rowId}-status`}><OrderStatus cells={cells} /></View>
        {cells.day ? <Text testID={`${rowId}-date`} numberOfLines={1} className="min-w-0 shrink text-sm text-muted-foreground">· {cells.day}</Text> : null}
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

/** v2's DataTableHeader (data-table/header.tsx:62-79): the sorted column shows its SortIcon after the label. The list
 *  is always newest first (v2's default, initial-settings.json:376-377) and offers no other sort, so the chevron on
 *  Date Created is a static down. */
function headCell({ id, label }: AreaColumn<OrdersColumnId>): JSX.Element {
  if (id !== 'date_created_gmt') {
    return <TableHead key={id} testID={`orders-head-${id}`} className={[ALIGN[id], FLEX[id]].filter(Boolean).join(' ')}>
      <Text>{label}</Text>
    </TableHead>;
  }
  return <TableHead key={id} testID={`orders-head-${id}`}>
    <View testID={`data-table-sort-${id}-desc`} className="max-w-full flex-row items-center gap-1">
      <Text numberOfLines={1} className="shrink">{label}</Text>
      <SortDownIcon testID="orders-sort-chevron" size={14} strokeWidth={1.5} className="text-foreground" />
    </View>
  </TableHead>;
}

/** v2's orders table (screens/main/orders/index.tsx): grouped by day, newest first; the chevron opens the order. */
export function OrdersTable({ local, store, onOpen, onEndReached, footer, active = false, onSync, now = () => new Date(), visible = ALL_COLUMNS, total = null, placeholder = false, showPayment = false, ...filters }: CellFilters & {
  /** Total's Payment Method display line is on: the table's Total cell shows the payment title (v2 cells/total.tsx:25). */
  showPayment?: boolean;
  /** No rows yet while the first page loads: v2's syncing rows (data-table/index.tsx:400-409). */
  placeholder?: boolean;
  /** The store's count of every order the query matches; null when it gives none. */
  total?: number | null;
  /** The columns the Orders display options leave on, in the order they are drawn; an unknown id is ignored. The chevron always shows. */
  visible?: readonly OrdersColumnId[];
  /** The store's list is loading: the sync button turns. */
  active?: boolean;
  /** Reloads the store's first page (the footer's sync button). */
  onSync?(): void;
  local: readonly PosOrder[];
  store: readonly StoreOrder[];
  onOpen(row: OrderTableRow): void;
  /** The list is within 10% of its end, or its rows do not fill it: once per content height. */
  onEndReached?(): void;
  footer?: ReactNode;
  now?: () => Date;
}) {
  // v2's list (data-table/index.tsx:388, FlatList `onEndReachedThreshold={0.1}`): it asks for more within a tenth
  // of a viewport of its end, which also covers rows that do not fill it; the screen guards the rest.
  const size = useRef({ viewport: 0, content: 0, fired: 0 });
  function nearEnd(offset = 0) {
    const { viewport, content, fired } = size.current;
    if (!onEndReached || !viewport || !content || content === fired || content - viewport - offset > viewport * 0.1) return;
    size.current.fired = content;
    onEndReached();
  }
  const { width } = useWindowDimensions();
  // v2 picks the row by pointer (list-frame/index.tsx:158): a touch tablet gets the touch rows; a narrow mouse window keeps them too.
  const pointer = usePointer();
  const touchRows = width < NARROW_WIDTH || pointer === 'coarse';
  const today = now();
  const storeMoney = useStoreMoney();
  const items = orderTableItems(local, store, today);
  const rows = items.filter(item => item.type === 'order');
  const ids = rows.map(row => row.id);
  // On web the row's focus() already scrolls it into view inside the ScrollView (the browser's default
  // focus scroll), so the list needs no scroll call.
  const keyboard = useRowKeyboard(ids, id => { const row = rows.find(r => r.id === id); if (row) onOpen(row); }, () => {});
  const webProps: ViewProps & { onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void } = Platform.OS === 'web'
    ? { tabIndex: 0, onKeyDown: keyboard.onKeyDown } : {};
  const columns = visible.flatMap(id => ORDERS_COLUMNS.filter(column => column.id === id));
  const frame = (
    <>
      <TableSurface testID="orders-table-surface">
        <ScrollView testID="orders-scroll" className="flex-1" scrollEventThrottle={16}
          onLayout={event => { size.current.viewport = event.nativeEvent.layout.height; nearEnd(); }}
          onContentSizeChange={(_, height) => { size.current.content = height; nearEnd(); }}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            Object.assign(size.current, { viewport: layoutMeasurement.height, content: contentSize.height });
            nearEnd(contentOffset.y);
          }}>
          <View testID="orders-keyboard" {...webProps as ViewProps}>
          {touchRows ? <View testID="orders-rows">
            {placeholder && SKELETON_ROWS.map(i => (
              <View key={i} testID={`orders-skeleton-row-${i}`} className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2">
                <View className="flex-1 gap-1"><View className={BAR} /><View className="h-5 w-1/2 rounded-lg bg-muted" /></View>
                <View className="h-5 w-16 rounded-lg bg-muted" />
              </View>
            ))}
            {items.map(item => item.type === 'day' ? dayHeadingView(item) : (
              <KeyboardRow key={item.id} index={ids.indexOf(item.id)} keyboard={keyboard} testID={`${item.kind === 'store' ? 'history' : 'order'}-keyrow-${item.order.id}`}>
              <OrderPhoneRow item={item} cells={orderRowCells(item, today, storeMoney)}
                prefix={item.kind === 'store' ? 'history' : 'order'} onOpen={onOpen} />
              </KeyboardRow>
            ))}
          </View> : (
          <Table testID="orders-table">
            <TableHeader>
              <TableRow>
                {columns.map(headCell)}
                <TableHead className="w-14 flex-none" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {placeholder && SKELETON_ROWS.map(i => <TableRow key={i} testID={`orders-skeleton-row-${i}`} className={ROW}>
                {columns.map(({ id }) => <TableCell key={id} className={[CELL, FLEX[id]].filter(Boolean).join(' ')}><View className={BAR} /></TableCell>)}
                <TableCell className="w-14 flex-none" />
              </TableRow>)}
              {items.map(item => {
                if (item.type === 'day') return dayHeadingView(item);
                const cells = orderRowCells(item, today, storeMoney);
                const prefix = item.kind === 'store' ? 'history' : 'order';
                return (
                  <KeyboardRow key={item.id} index={ids.indexOf(item.id)} keyboard={keyboard} testID={`${prefix}-keyrow-${item.order.id}`}>
                  <TableRow testID={`${prefix}-row-${item.order.id}`} className={ROW}>
                    {columns.map(({ id }) => orderCell(id, cells, `${prefix}-${item.order.id}`, item, filters, showPayment))}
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
        {/* Local rows are not on the store yet, so they are added to its total. */}
        <TableCount shown={rows.length} total={total === null ? null : total + rows.filter(row => row.kind === 'local').length} active={active} onSync={onSync} />
      </CaptionRowInset>
    </>
  );
  return placeholder ? <View testID="orders-loading" aria-busy accessibilityLabel="Loading…" className="min-h-0 flex-1">{frame}</View> : frame;
}
