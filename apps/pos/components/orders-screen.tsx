import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@tallyui/components';
import { Button, Loader, OrderFilterBar, Receipt, SearchInput, Text } from '@tallyui/components';
import { type PaymentMethodDescriptor, type StoreOrder, type SyncContext } from '@tallyui/core';
import { plainMoney, useFormatStoreMoney } from '../lib/money/store-money';
import { StoreMoneyFor } from '../lib/money/store-money-for';
import { buildReceiptDataFromPosOrder, buildReceiptDataFromStoreOrder, orderFiltersQuery, type PosOrder, type ReceiptConfig, type UseOrderEditOptions } from '@tallyui/pos';
import { useOutbox } from '../lib/sale/outbox-context';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { cashierNameFor, type CashierName } from '../lib/auth/cashier-name';
import type { CustomerSource } from '../lib/customers/customer-source';
import { type customerOptionPages, useCustomerOptions } from '../lib/customers/use-customer-options';
import { REGISTER_ID } from '../lib/register/register-id';
import { namedRegister, saleRegister, useRegisterFacts } from '../lib/register/sale-register';
import { initialOrderFilters, laterCopy, matchesOrderFilters, matchesOrderSearch, storeOrderSort, WOO_CREATED_VIA_OPTIONS, WOO_STATUS_LABELS, type OrderHistorySource } from '../lib/orders/order-history';
import { DEFAULT_ORDERS_SORT, sortableOrderFields, type OrdersSort } from '../lib/orders/order-days';
import { orderPaymentOptions } from '../lib/orders/order-payment-methods';
import { refreshBuyer } from '../lib/orders/store-buyer';
import { useOrderRefresh } from '../lib/orders/use-order-refresh';
import { useStoreBuyer } from '../lib/orders/use-store-buyer';
import { areaDisplayShown, useAreaColumns } from '../lib/area-columns';
import { useAreaState } from '../lib/area-memory';
import { loadAreaSort, saveAreaSort } from '../lib/area-sort';
import { useSearchTerm } from '../lib/search-term';
import { nextSort } from '../lib/table-sort';
import { ORDERS_COLUMNS, OrdersTable, useOrdersResize } from './orders-table';
import { AreaDisplayOptions } from './area-display-options';
import { EmptyState } from './empty-state';
import { ListErrorBoundary } from './inline-error-boundary';
import { OrderDetailSheet, orderPaymentState } from './order-detail';
import { OrderEditTab } from './order-edit-tab';
import { ReceiptCopyLine } from './receipt-identity';
import { ReceiptEmail } from './receipt-email';
import { ReceiptEmailsOff } from './missing-lists-notice';
import { ReceiptPrintSheet } from './receipt-print-sheet';
import { ReceiptStoreLine } from './receipt-store-line';
import { ReceiptNotSent } from './receipt-not-sent';
import { ReceiptTotalsNotice } from './receipt-totals-notice';
import { canSyncOrder, isNeverStored, ReceiptSyncOrder } from './receipt-sync-order';
import { ReceiptZoom } from './receipt-zoom';
import { StoredPayments } from './stored-payments';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import { useReceiptPrintCount } from '../lib/receipts/use-receipt-print-count';
import { formatPrintedAt } from '../lib/receipts/use-receipt-printed-at';
import type { ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import type { ReceiptMailer } from '../lib/receipts/receipt-mailer';
import { AreaToolbar, useAreaGutter } from './area-header';
import { RefusedOrdersNotice } from './refused-orders-notice';
import { toast } from '../lib/toast/toast';

// v2's orders.refresh_failed (core.json:975), toasted as a warning by order-actions.tsx:57-79.
export const ORDER_REFRESH_FAILED = "Couldn't refresh this order. The copy on this device is unchanged — check your connection and try again.";

// The pages without a new order asked for in a row before the cashier is asked.
const BLANK_PAGES = 5;

// Order ids, one entry per running request: the same order can have two.
const running = (id: string, on: boolean) => (ids: readonly string[]) => on ? [...ids, id] : ids.filter((_, i) => i !== ids.indexOf(id));

export function OrdersScreen({ onBack, history, storeName, storeId, cashierName, cashierId, cashiers, canViewOthersSales = false, paymentMethods = [], customerPages, onReview, receiptEmails, receiptEmailsMissing, mailer, orderEdit, shown = true, storageRefuses, canChangePayment = false }: {
  onBack(): void; history: OrderHistorySource | null; storeName: string; cashierName: string;
  orderEdit?: { connector: UseOrderEditOptions['connector']; context: SyncContext; customers: CustomerSource | null; storageDegraded: boolean; canEditOrderStatus: boolean };
  /** The cashier may change the payment method of a sale this till made, and its database takes writes. */
  canChangePayment?: boolean;
  storeId?: string;
  cashierId?: string;
  /** The cashiers signed in on this device, for the table's Cashier cells and the order sheet's identity line. */
  cashiers?: readonly CashierName[];
  /** The cashier may see others' sales, so a row's Cashier chip filters the list; without it the chip is read-only. */
  canViewOthersSales?: boolean;
  paymentMethods?: readonly PaymentMethodDescriptor[];
  customerPages?: ReturnType<typeof customerOptionPages>;
  onReview?(): void;
  receiptEmails?: ReceiptEmailCollection;
  receiptEmailsMissing?: boolean;
  /** The store's email route; without it a receipt offers no email. The app's one sender (receipt-email-sender.tsx) posts the queued rows. */
  mailer?: ReceiptMailer | null;
  /** True, with a toast, while the local database is stopped (`useStorageStop`). */
  storageRefuses?: () => boolean;
  /** False while another route covers the screen: it stays mounted, and asks the store for nothing by itself. */
  shown?: boolean;
}) {
  const outbox = useOutbox();
  const zone = useStoreZone(), timezone = zone ?? 'device';
  const registerFacts = useRegisterFacts();
  const fields = history?.fields ?? [];
  const initial = useMemo(() => initialOrderFilters(fields, cashierId), [fields, cashierId]);
  const [value, setValue] = useAreaState('orders-filters', initial);
  const customers = useCustomerOptions(customerPages, value.customerId);
  // Cashiers picked from a row's chip: the bar's Cashier options are the signed-in one, this device's, then these.
  const [picked, setPicked] = useAreaState<Array<{ value: string; label: string }>>('orders-picked-cashiers', []);
  // They go with the right to see others' sales, and so does a filter on any other cashier: no name or list outlives the right.
  if (!canViewOthersSales && picked.length > 0) {
    setPicked([]);
  }
  if (!canViewOthersSales && value.cashierId !== undefined && value.cashierId !== cashierId) setValue({ ...value, cashierId: initial.cashierId });
  const offered: CashierName[] = [...(cashierId !== undefined ? [{ id: cashierId, name: cashierName }] : []),
    ...(canViewOthersSales ? [...(cashiers ?? []), ...picked.map(o => ({ id: o.value, name: o.label })),
      // The filter's own cashier may have left this device: offered by number while the filter is on them.
      ...(value.cashierId !== undefined ? [{ id: value.cashierId, name: '' }] : [])] : [])];
  const [orders, setOrders] = useState<StoreOrder[]>([]);
  // A reload clears the rows, but the selected method still needs its label.
  const [seenPayments, setSeenPayments] = useAreaState<StoreOrder['payments']>('orders-seen-payments', []);
  useEffect(() => {
    if (!orders.length) return;
    setSeenPayments(previous => {
      const seen = new Map(previous.map(payment => [payment.method, payment]));
      for (const { payments } of orders) {
        for (const payment of payments) {
          if (payment.method && !seen.get(payment.method)?.title) seen.set(payment.method, payment);
        }
      }
      return [...seen.values()];
    });
  }, [orders]);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [list, setList] = useState<number>(); // The request that asked for the first page.
  // A later page repeated an order or changed the total: the list may have skipped one, and no count tells.
  const [unsure, setUnsure] = useState(false);
  const [blank, setBlank] = useState(0); // Pages in a row that brought no new order.
  const [sort, setSort] = useState(() => loadAreaSort('orders', sortableOrderFields(history?.sorts ?? []), DEFAULT_ORDERS_SORT));
  const byDate = sort.field === 'date_created_gmt';
  // This till's sales seen unsynced since page 1 was asked for: the store's list may not know them, so they stay at the top.
  const [early, setEarly] = useState<ReadonlySet<string>>(new Set());
  const unsynced = outbox.enabled ? outbox.recent.filter(order => order.syncStatus !== 'applied' && !early.has(order.id)) : [];
  if (unsynced.length > 0) setEarly(new Set([...early, ...unsynced.map(order => order.id)]));
  const [loading, setLoading] = useState(history !== null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<{ data: ReturnType<typeof buildReceiptDataFromPosOrder>; config: ReceiptConfig; posOrder?: PosOrder; storeOrder?: StoreOrder } | null>(null);
  const [viewing, setViewing] = useState<StoreOrder | null>(null);
  const barShown = outbox.enabled && !!history && fields.length > 0 && !opened && !viewing;
  useEffect(() => {
    // The bar comes back with an empty search box, so the options go back to the default list.
    if (!barShown) customers.reset();
  }, [barShown]);
  const listed = viewing && orders.find(order => order.id === viewing.id);
  if (viewing && listed && viewing !== listed) {
    const latest = laterCopy(viewing, listed);
    if (latest === listed) setViewing(listed);
    else setOrders(orders.map(order => order === listed ? latest : order));
  }
  const [syncing, setSyncing] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState<readonly string[]>([]); // A save can outlive its closed sheet and overlap the next one's.
  const [unsaved, setUnsaved] = useState<readonly string[]>([]);
  const [asking, setAsking] = useState<'close' | 'receipt' | null>(null);
  if (asking && !unsaved.length) setAsking(null);
  const { term, query: search, type, set } = useSearchTerm('orders');
  const [columns, setColumns] = useAreaColumns('orders', ORDERS_COLUMNS);
  const resize = useOrdersResize(columns.filter(column => column.visible).map(column => column.id));
  // v2's page gutter (ground.ts:46-72): the bar, the table card (OrdersTable) and this page's notes; the receipt keeps 16.
  const gutter = useAreaGutter();
  const request = useRef(0);
  useOrderRefresh({ active: shown && !viewing && !opened, history, orders, request, setOrders });
  // v2 counts prints, not opens (use-receipt-data.ts:108-109): the receipt is a copy only once printed, as the sale's COPY n.
  const receiptId = opened ? opened.posOrder?.id ?? opened.data.header.orderNumber : null;
  const copies = useReceiptPrintCount(receiptId);
  const localOrders = outbox.enabled ? outbox.orders : null;
  const buyer = useStoreBuyer(opened, localOrders, history?.buyer, history?.account);
  const data = useMemo(() => opened?.posOrder && buyer.customer !== undefined
    ? buildReceiptDataFromPosOrder({ ...opened.posOrder, customer: buyer.customer }, opened.config)
    : opened?.data, [opened, buyer.customer]);
  const liveOpened = opened?.posOrder && ((outbox.enabled && outbox.recent.find(o => o.id === opened.posOrder!.id)) || opened.posOrder);
  // The queue row's id for an opened store order: the local sale's when this till rang it, so the sale has one row.
  const [emailRow, setEmailRow] = useState<{ opened: typeof opened; id: string; sale?: PosOrder } | null>(null);
  useEffect(() => {
    if (!opened?.storeOrder || !localOrders) return;
    const { id, clientOrderId } = opened.storeOrder;
    let active = true;
    void (async () => {
      let sale: PosOrder | undefined;
      // A failed read counts as no sale here: the notice and the "not sent" lines are lost until the page loads again (RxDB keeps the failed query).
      try { if (clientOrderId) sale = (await localOrders.findOne(clientOrderId).exec())?.toMutableJSON(); } catch { sale = undefined; }
      if (active) setEmailRow({ opened, id: sale ? sale.id : id, sale });
    })();
    return () => { active = false; };
  }, [opened, localOrders]);
  // The register that made the sale, not the one the till is at now: this till's own sale says it, else the store's order.
  const behind = emailRow && emailRow.opened === opened ? emailRow : null;
  const ownSale = opened?.posOrder ?? behind?.sale, storeRegisterId = behind && opened?.storeOrder?.registerId;
  const registerName = registerFacts && ((ownSale && saleRegister(registerFacts, ownSale)?.name)
    || (storeRegisterId && namedRegister(registerFacts, storeRegisterId).name));
  // TallyUI's top Reprint line stays off: the app's copy line, in the footer, carries it after the totals as v2's does.
  const receipt = data && { ...data, fiscal: { ...data.fiscal, is_reprint: false, reprint_count: 0 },
    ...(registerName ? { register: { id: REGISTER_ID, name: registerName }, header: { ...data.header, register: REGISTER_ID } } : {}) };
  const emailId = isNeverStored(liveOpened) ? null : liveOpened ? liveOpened.id : emailRow && emailRow.opened === opened ? emailRow.id : null;

  async function loadPage(nextPage: number, query: string) {
    const mine = ++request.current;
    if (nextPage === 1) {
      setOrders([]);
      setHasMore(false);
      setTotal(null);
      setPage(0);
      setList(mine);
      setUnsure(false);
      setBlank(0);
      setEarly(new Set());
    }
    setLoading(true);
    setFailed(false);
    try {
      const filters = fields.length > 0 ? orderFiltersQuery(value, timezone) : undefined;
      const result = await (!byDate || sort.direction !== DEFAULT_ORDERS_SORT.direction ? history!.list(nextPage, query || undefined, filters, storeOrderSort(sort))
        : filters ? history!.list(nextPage, query || undefined, filters)
        : query ? history!.list(nextPage, query) : history!.list(nextPage));
      if (mine !== request.current) return;
      setOrders(current => [...result.orders.reduce(
        (merged, order) => merged.set(order.id, laterCopy(merged.get(order.id) ?? order, order)),
        new Map(current.map(order => [order.id, order]))).values()]);
      setHasMore(result.hasMore);
      setTotal(result.total ?? null);
      if (nextPage > 1 && ((result.total ?? null) !== total || result.orders.some(({ id }) => orders.some(order => order.id === id)))) setUnsure(true);
      const grew = result.orders.some(({ id }) => nextPage === 1 || !orders.some(order => order.id === id));
      setBlank(count => grew ? 0 : count + 1);
      setPage(nextPage);
    } catch {
      if (mine !== request.current) return;
      setFailed(true);
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }

  // Such a page leaves the list's height as it was, so the list asks for nothing. Before paint: `onEndReached` finds it loading.
  useLayoutEffect(() => {
    if (blank > 0 && hasMore) { if (blank % BLANK_PAGES) void loadPage(page + 1, search); else setFailed(true); }
  }, [blank]);

  useEffect(() => {
    if (outbox.enabled && history) void loadPage(1, search);
  }, [outbox.enabled, history, search, value, value.dateRange && timezone, sort]);

  function sortBy(next: OrdersSort) {
    setSort(next);
    saveAreaSort('orders', next);
  }

  function scan(code: string) { if (outbox.enabled && opened === null && viewing === null) set(code); }
  // Orders keeps the claim while a receipt or detail is open, so the till underneath does not ring the scan up.
  useWedgeScanner(scan, true);

  function clear() { set(''); setValue(initial); }

  // An order as the store holds it now takes its older copy's place in the list and in the open sheet.
  function show(fresh: StoreOrder) {
    setOrders(current => current.map(order => order.id === fresh.id ? laterCopy(order, fresh) : order));
    setViewing(current => current?.id === fresh.id ? laterCopy(current, fresh) : current);
    const read = history?.buyer;
    if (read && localOrders && fresh.clientOrderId) {
      void localOrders.findOne(fresh.clientOrderId).exec().then(async row => {
        if (row?.syncStatus === 'applied' && row.serverRefs?.orderId && row.serverRefs.orderId === fresh.id) {
          await refreshBuyer(localOrders, row.toMutableJSON(), read, history.account);
        }
      }).catch(() => { /* Opening the receipt checks again. */ });
    }
  }

  // v2's Sync (order-actions.tsx:57-79): re-read this one order and redraw the sheet and its row; a failure keeps both.
  async function sync(id: string) {
    setSyncing(running(id, true));
    try {
      const fresh = await history!.get!(id);
      if (!fresh) throw new Error('The store has no such order');
      show(fresh);
    } catch { toast({ type: 'warning', title: ORDER_REFRESH_FAILED }); }
    finally { setSyncing(running(id, false)); }
  }

  function open(row: PosOrder) {
    const config: ReceiptConfig = { storeName, cashier: cashierName };
    setOpened({ data: buildReceiptDataFromPosOrder(row, config), config, posOrder: row });
  }

  function openStoreReceipt(order: StoreOrder) {
    const config: ReceiptConfig = { storeName, cashier: cashierName };
    setOpened({ data: buildReceiptDataFromStoreOrder(order, config), config, storeOrder: order });
  }

  function leave(action: 'close' | 'receipt', confirmed = false) {
    if (unsaved.length && !confirmed) return setAsking(action);
    if (action === 'receipt' && viewing) openStoreReceipt(viewing);
    else setViewing(null);
  }

  const own = outbox.enabled ? outbox.recent.filter(order => matchesOrderSearch(order, search) && matchesOrderFilters(order, value, cashierId, timezone)) : [];
  // In a sort other than by date a synced sale stands at its own place in the store's list, perhaps on a page not loaded
  // yet. Only that list's end tells that the store did not bring it. Offline every sale of this till stands at the top.
  const atTop = (order: PosOrder) => byDate || (failed && page === 0) || order.syncStatus !== 'applied' || early.has(order.id);
  const local = own.filter(atTop);
  const ended = !byDate && page > 0 && !hasMore && !loading && !failed;
  const last = ended ? own.filter(order => !atTop(order)) : [];
  const filtered = (['status', 'customerId', 'cashierId', 'registerId', 'paymentMethod', 'storeId', 'createdVia'] as const)
    .some(key => value[key] !== initial[key]) || value.dateRange?.from !== initial.dateRange?.from || value.dateRange?.to !== initial.dateRange?.to;
  // The store has no second sort key, so among equal values its pages repeat some orders and leave others out.
  const incomplete = ended && (unsure || (total !== null && orders.length < total));
  const footer = history ? <>
    {/* v2's list footer (data-table/list-footer.tsx): a centred Loader under the last row while a page loads. */}
    {loading && page > 0 && <View testID="orders-page-spinner" className="items-center justify-center bg-card p-2"><Loader /></View>}
    {failed && <>
      <Text>Store orders couldn't be loaded.</Text>
      <Button testID="orders-history-retry" disabled={loading} onPress={() => { void loadPage(page + 1, search); }}><Text>Try again</Text></Button>
    </>}
    {incomplete && <>
      <Text testID="orders-sort-left-out">Some orders may be missing from this sort.</Text>
      <Button testID="orders-sort-by-date" onPress={() => sortBy(DEFAULT_ORDERS_SORT)}><Text>Sort by date</Text></Button>
    </>}
  </> : undefined;
  return (
    <View className="flex-1 bg-background">
      <AreaToolbar area="orders" title="Orders" onBack={onBack}
        search={outbox.enabled && !opened && !viewing ? <SearchInput testID="search-orders" value={term} onChangeText={type} placeholder="Search Orders" /> : null}>
        <AreaDisplayOptions area="orders" columns={ORDERS_COLUMNS} settings={columns} onChange={setColumns} />
      </AreaToolbar>
      {outbox.enabled && !opened && !viewing && <RefusedOrdersNotice className={`pb-3 ${gutter}`} orders={outbox.orders} onOpen={open} onReview={onReview} />}
      {barShown && <View className={`pb-3 ${gutter}`}>
        <ListErrorBoundary><ScrollView testID="orders-chip-row" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerClassName="items-center gap-2">
          <OrderFilterBar value={value} fields={fields} initial={initial} timezone={timezone} onChange={next => {
            const chosen = customers.options.find(o => o.value === next.customerId);
            if (chosen && chosen.value !== '0' && chosen.value !== value.customerId) customers.keep(chosen);
            setValue(next);
          }}
            options={{ status: Object.entries(WOO_STATUS_LABELS).map(([value, label]) => ({ value, label })),
              paymentMethod: orderPaymentOptions(paymentMethods, [{ payments: seenPayments }]),
              customer: [{ value: '0', label: 'Guest' }, ...customers.options],
              cashier: [...new Set(offered.map(o => o.id))].map(id => ({ value: id, label: cashierNameFor(offered, id) })), createdVia: WOO_CREATED_VIA_OPTIONS }}
            {...(customerPages && { onCustomerSearch: customers.search, onCustomerEndReached: customers.more })} />
        </ScrollView></ListErrorBoundary>
      </View>}
      {outbox.enabled
        ? buyer.checking ? <View className="gap-2 px-4">
            <Text testID="receipt-checking">Checking this order in WooCommerce…</Text>
            <Button testID="receipt-checking-back" onPress={() => setOpened(null)}><Text>Back</Text></Button>
          </View> : opened
          ? <View className="min-h-0 flex-1 px-4 pb-4">{opened.storeOrder && <NotPaidLine order={opened.storeOrder} />}
            {buyer.note && <Text testID="receipt-buyer-note" className="pb-2 text-sm text-warning-text">{buyer.note}</Text>}
            {/* The order's own currency: the store's format only when it is the store's (a USD order on a EUR store reads $12.50). */}
            <StoreMoneyFor currency={opened.data.currency}><ReceiptZoom
              above={<ReceiptTotalsNotice order={liveOpened ?? behind?.sale} orders={localOrders} canSave={canSyncOrder(liveOpened)} />}><ReceiptPrintSheet orderId={opened.posOrder?.id ?? opened.data.header.orderNumber}>
            {/* The live copy: a sale that reaches the store while its receipt is open loses the line. */}
            <ReceiptStoreLine posOrder={liveOpened} />
            <Receipt receipt={receipt!} posOrder={opened.posOrder} newSale={() => setOpened(null)} doneLabel="Back"
              formatDate={zone ? iso => formatPrintedAt(new Date(iso), zone) : undefined}
              footerSlot={copies > 0 ? <ReceiptCopyLine count={copies} /> : undefined} />
            <ReceiptNotSent order={liveOpened ?? (emailRow?.opened === opened ? emailRow.sale : undefined)} />
            </ReceiptPrintSheet></ReceiptZoom></StoreMoneyFor>
            <ReceiptSyncOrder posOrder={liveOpened} storageRefuses={storageRefuses} onRequeue={ids => (outbox.enabled ? outbox.requeue(ids) : Promise.resolve(0))} />
            {mailer && receiptEmails && emailId ? <ReceiptEmail key={emailId} collection={receiptEmails} orderId={emailId}
              defaultEmail={(buyer.customer !== undefined ? buyer.customer : (liveOpened ?? opened.storeOrder)?.customer)?.email ?? ''}
              localOnly={!!liveOpened && !liveOpened.serverRefs?.orderId} storeOrderId={opened.storeOrder?.id} /> : null}
            {mailer && receiptEmailsMissing && emailId ? <ReceiptEmailsOff /> : null}</View>
          : local.length === 0 && last.length === 0 && orders.length === 0 && !failed && !loading && !incomplete && !hasMore
            ? search !== '' || filtered
              ? <EmptyState kind="no-results" title="No orders match these filters" action={{ label: 'Clear filters', onPress: clear }} />
              : <EmptyState kind="empty" title="No orders yet" description="Sales you take will appear here." />
            // `loading` is in the key: a new search or filter tries the list again when its answer arrives.
            : <ListErrorBoundary resetKey={`${search}:${loading}`}>{() => <OrdersTable local={local} store={orders} last={last} footer={footer} active={loading} total={total}
              placeholder={loading && local.length === 0 && orders.length === 0}
              // v2's guard (useGuardedExtendLimit): none while a page loads, when exhausted, or after a failure until Try again.
              onEndReached={() => { if (hasMore && !loading && !failed) void loadPage(page + 1, search); }}
              list={list}
              resize={resize}
              sort={sort} sorts={history?.sorts} onSort={field => sortBy(nextSort(sort, field))}
              showPayment={areaDisplayShown(columns, 'total', 'payment_method')}
              onSync={history ? () => { void loadPage(1, search); } : undefined}
              // v2's cell taps (status-filter-cell.tsx:29, order/customer.tsx:39) set the bar's filter, so only where it shows.
              onFilterStatus={fields.length > 0 ? status => setValue(v => ({ ...v, status })) : undefined}
              onFilterCustomer={fields.length > 0 ? (id, name) => {
                setValue(v => ({ ...v, customerId: id }));
                // The Customer chip names the customer from its options.
                if (id !== '0') customers.keep({ value: id, label: name });
              } : undefined}
              cashiers={cashiers}
              onFilterCashier={canViewOthersSales && fields.includes('cashierId') ? (id, name) => {
                setValue(v => ({ ...v, cashierId: id }));
                // The Cashier chip names the cashier from its options.
                if (id !== cashierId) setPicked(list => list.some(o => o.value === id) ? list : [...list, { value: id, label: name }]);
              } : undefined}
              onReceipt={row => { if (row.kind === 'store') openStoreReceipt(row.order); else open(row.order); }}
              onOpen={row => { if (row.kind === 'store') setViewing(row.order); else open(row.order); }} />}</ListErrorBoundary>
        : <View testID="orders-unavailable" className={`py-4 ${gutter}`}><Text>Orders show once the store is connected.</Text></View>}
      {outbox.enabled && viewing && !opened && <OrderDetailSheet order={viewing} onReceipt={() => leave('receipt')} onClose={() => leave('close')}
        edit={orderEdit ? <OrderEditTab key={viewing.id} {...orderEdit} order={viewing} onOrder={show}
          onUnsaved={setUnsaved} onSaving={on => setSaving(running(viewing.id, on))} /> : undefined}
        payments={rows => <StoredPayments key={viewing.id} order={viewing} orders={localOrders} canChange={canChangePayment} paymentMethods={paymentMethods}
          cashier={cashierId ? { id: cashierId, name: cashierName } : undefined}
          onChanged={history?.get ? () => { void sync(viewing.id); } : undefined}>{rows}</StoredPayments>}
        onSync={history?.get ? () => { void sync(viewing.id); } : undefined} syncing={syncing.includes(viewing.id)} saving={saving.includes(viewing.id)}
        known={{ store: storeId === undefined ? undefined : { id: storeId, name: storeName }, cashiers }} />}
      {outbox.enabled && viewing && !opened && asking && <AlertDialog open onOpenChange={next => { if (!next) setAsking(null); }}>
        <AlertDialogContent testID="order-unsaved">
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>{`Not saved yet: ${unsaved.join(', ')}.`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild><Button variant="outline" testID="order-unsaved-keep"><Text>Keep editing</Text></Button></AlertDialogCancel>
            <AlertDialogAction asChild onPress={() => leave(asking, true)}>
              <Button variant="destructive" testID="order-unsaved-leave"><Text>Leave without saving</Text></Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </View>
  );
}

// v2's receipt mark (receipt/receipt.tsx:75): a live order the store does not count as paid says what is due, in the
// sheet's description above the receipt, unprinted. The rule is the order view's (orderPaymentState). The till's own
// sales are paid at tender and never get it: only a store order passes one.
function NotPaidLine({ order }: { order: StoreOrder }) {
  const formatMoney = useFormatStoreMoney();
  const { owing, remainingMinor } = orderPaymentState(order);
  if (!owing) return null;
  const money = formatMoney({ amount: remainingMinor, currency: order.currency }) ?? plainMoney({ amount: remainingMinor, currency: order.currency });
  return <Text testID="receipt-not-paid" className="pb-2 text-sm text-warning-text">{`Not paid · ${money} due`}</Text>;
}
