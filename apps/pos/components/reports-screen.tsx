import { useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import type { RxCollection } from 'rxdb';
import { Path } from 'react-native-svg';
import { ClosurePanel as StoreClosurePanel, createSvgIcon, IconButton, ShoppingCartCheckIcon, Text } from '@tallyui/components';
import { useFormatStoreMoney, useStoreMoney } from '../lib/money/store-money';
import { useStoreNumbers } from '../lib/money/store-number';
import {
  replacedOrderIds, useClosureRows, useStoreRefundsInRange,
  formatClosureDate, presetRange, useStoreOrdersInRange, type Closure, type DatePreset, type DayRange, type PosOrder,
} from '@tallyui/pos';
import { Portal } from '@tallyui/primitives';
import { cashierNameFor, deviceCashiers } from '../lib/auth/cashier-name';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { useIsOnline } from '../lib/online/online-status';
import { useRegister } from '../lib/register/register-context';
import { namedRegister, oneRegisterName, salesRegisterName, useRegisterFacts } from '../lib/register/sale-register';
import { printReceipt } from '../lib/receipts/print-receipt';
import { closuresCsv } from '../lib/reports/closures-csv';
import { categoryFigures, productCategoryChoices, productsInCategory } from '../lib/reports/category-figures';
import { productFigures } from '../lib/reports/product-figures';
import { useLeftOut } from '../lib/reports/left-out';
import { periodRefunds } from '../lib/reports/period-refunds';
import { closuresScope, periodNow, salesPeriod } from '../lib/reports/report-scope';
import type { ReportStatusMode } from '../lib/reports/room-orders';
import { rangeBounds, salesRoom, salesRoomOf, type Compare } from '../lib/reports/sales-room';
import { closuresContext, mergeClosures } from '../lib/reports/store-closures';
import { posRefundsConnector, storeRoom, useReportContext, type ReportScope } from '../lib/reports/store-read';
import { salesTableCsv } from '../lib/reports/sales-table-csv';
import { cashiersTable, categoriesTable, ordersTable, paymentsTable, productsTable, refundsByDayTable, refundsTable, taxesTable, whereSoldTable } from '../lib/reports/sales-tables';
import { useMinuteClock } from '../lib/reports/use-minute-clock';
import { useReportDay } from '../lib/reports/use-report-day';
import { wholeMoney } from '../lib/reports/whole-money';
import { useOutbox } from '../lib/sale/outbox-context';
import { ordersDatabaseName } from '../lib/sale/order-store';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { libraryZone } from '../lib/time/store-zone';
import { toast } from '../lib/toast/toast';
import { ClosureList, ClosuresExportButton, type ClosureFilter } from './closure-list';
import { ClosurePanel } from './closure-panel';
import { ClosurePrint } from './closure-print';
import { ClosureStats } from './closure-stats';
import { HourlyBars } from './hourly-bars';
import { FolderIcon, TagIcon } from './icons';
import { ListErrorBoundary } from './inline-error-boundary';
import { MenuChip } from './menu-chip';
import { ReportCards, type ReportTable } from './report-cards';
import { CompareChip, LeftOutChip, PrintSummaryButton, ReportChips, reportCashiers } from './report-chips';
import { ReportsHero } from './reports-hero';
import { periodLabel, ReportsPeriod } from './reports-period';
import { PrintSheet } from './print-sheet';
import { SalesSummaryPrint } from './sales-summary-print';
import { SalesTable } from './sales-table';
import { SalesTablePrint } from './sales-table-print';
import { Segmented } from './segmented';
import { SessionCard } from './session-card';
import { TillStrip } from './till-strip';
import { AreaToolbar, useAreaGutter } from './area-header';

// lucide `arrow-left`, v2's `arrowLeft` on `reports-back-sales`.
const ArrowLeftIcon = createSvgIcon('ArrowLeftIcon', () => <><Path d="m12 19-7-7 7-7" /><Path d="M19 12H5" /></>);

// Each room's padding. v2 (reports/index.tsx `ground.p`, page-bar `ground.pt` with no bottom padding) leaves one page
// gutter between the bar and the first card, the gutter at the sides too: 12 px in a window, 16 on a phone
// (ground.ts:46-72, useAreaGutter). The AreaToolbar row above ends in `pb-2` in both layouts (the rail's row, or the
// scope title's row with no rail), so the room's top is `pt-2`: 8 + 8, where `p-4` gave 24. Whole literals.
const ROOM = { 'px-3': 'gap-4 px-3 pb-4 pt-2', 'px-4': 'gap-4 px-4 pb-4 pt-2' } as const;

export function ReportsScreen({ storeName, currency, locale = 'en-US', onBack }: {
  storeName: string; currency: string; locale?: string; onBack(): void;
}) {
  const formatMoney = useFormatStoreMoney();
  const storeMoney = useStoreMoney();
  const numbers = useStoreNumbers();
  const timezone = libraryZone(useStoreZone());
  const zone = timezone === 'device' ? undefined : timezone;
  const outbox = useOutbox();
  const orders = outbox.enabled ? outbox.orders : null;
  const { session, cashiers } = useSession();
  const { products: catalogueProducts, catalogue } = useCatalogue();
  const user = session?.tokens.user;
  const register = useRegister();
  const registerFacts = useRegisterFacts();
  const [period, setPeriod] = useState<DatePreset | DayRange>('today');
  const preset = typeof period === 'string' ? period : undefined;
  const [compare, setCompare] = useState<Compare>('yesterday');
  const [cashierId, setCashierId] = useState<string | null>(null);
  const [scope, setScope] = useState<ReportScope>('store');
  const [statusMode, setStatusMode] = useState<ReportStatusMode>('done');
  const { leftOut, include: includeOrders, clear: clearLeftOut } = useLeftOut();
  const now = useMinuteClock();
  const [sales, setSales] = useState<PosOrder[]>([]);
  const [successors, setSuccessors] = useState<PosOrder[]>([]);
  const [rows, setRows] = useState<Closure[]>([]);
  // The document the print sheet shows, mounted for the browser's print as long as the sheet is open.
  const [sheet, setSheet] = useState<Closure | 'x' | 'summary' | null>(null);
  const [tablePrint, setTablePrint] = useState(false);
  const reprint = sheet ?? (tablePrint ? 'table' : null);
  // The open sheet's document printed, so its button says Print again.
  const [printed, setPrinted] = useState(false);
  const [openClosureId, setOpenClosureId] = useState<string | null>(null);
  const [openStoreId, setOpenStoreId] = useState<string | null>(null);
  const [openTable, setOpenTable] = useState<ReportTable | null>(null);
  const [productCategory, setProductCategory] = useState('all');
  const [productBrand, setProductBrand] = useState('all');
  const [printRequest, setPrintRequest] = useState(0);
  // The chart view is device state for the visit (v2 reports LEDGER 23): not persisted, in no query.
  const [chartView, setChartView] = useState<'hour' | 'run'>('hour');
  // v2 reports/index.tsx `room`: Closures replaces Sales in the same screen; device state for the visit, not persisted.
  const [reportsRoom, setReportsRoom] = useState<'sales' | 'closures'>('sales');
  const [closuresPeriod, setClosuresPeriod] = useState<DatePreset | DayRange>('today');
  // The presets are read from the store's current day; it waits while a print sheet or a table is open.
  const day = useReportDay(now, timezone, sheet !== null || openTable !== null);
  const closuresRange = useMemo(() => typeof closuresPeriod === 'string' ? presetRange(closuresPeriod, day, timezone) : closuresPeriod, [closuresPeriod, day, timezone]);
  const [closuresCashier, setClosuresCashier] = useState<string | null>(null);
  const [closureFilter, setClosureFilter] = useState<ClosureFilter>('all');
  const wide = useWindowDimensions().width >= 600;
  const gutter = useAreaGutter();
  locale = locale.replaceAll('_', '-');
  const { range, multiDay, comparison, bounds, since, weekday, comparisonName, chartName } = useMemo(
    () => salesPeriod(period, compare, day, locale, zone), [period, compare, day, locale, zone]);
  const connector = catalogue?.connector;
  const readContext = useReportContext(connector, session);
  // v2 reads every status and filters on the device (context.tsx:174-177); the POS's own orders, created in the range.
  const storeQuery = useMemo(() => scope === 'store'
    ? { createdVia: 'woocommerce-pos', dateRange: { after: since, before: bounds.endIso } } : null, [scope, since, bounds.endIso]);
  const storeRead = useStoreOrdersInRange(connector ?? null, readContext, storeQuery);
  const refundConnector = useMemo(() => connector ? posRefundsConnector(connector) : null, [connector]);
  const refundRead = useStoreRefundsInRange(refundConnector, readContext, scope === 'store'
    ? { range, timezone, currency, scope: { createdVia: 'woocommerce-pos', ...(cashierId !== null && { cashierId }) } } : null);
  const shown = cashierId === null ? sales : sales.filter(order => order.cashierRef === cashierId);
  const { label, dates } = periodLabel(range, preset ?? 'custom', locale);
  const periodName = label ?? dates;
  const { live, nowKey } = periodNow(range, multiDay, now, zone);
  const today = formatClosureDate(new Date().toISOString(), { timezone, locale }).date_ymd;
  const storeKey = session ? ordersDatabaseName(session) : '';
  const active = register.enabled && (register.session?.status === 'open' || register.session?.status === 'counting') ? register.session : null;
  const { closures: ownClosures, openSession } = closuresScope(rows, { range: closuresRange, storeKey, cashier: closuresCashier, today, active, zone });
  // The store's closures, other tills' and WCPOS's too, read only while the room is shown.
  const online = useIsOnline();
  const closuresRead = useMemo(() => readContext && closuresContext(readContext), [readContext]);
  const inClosures = reportsRoom === 'closures';
  const storeClosures = useClosureRows({
    connector: inClosures ? connector ?? null : null, context: inClosures ? closuresRead : null, local: [], online, today, timezone,
    scope: { from: closuresRange.from, to: closuresRange.to, registerId: '', storeKey, cashier: closuresCashier ?? undefined },
  });
  const closures = mergeClosures(ownClosures, storeClosures.rows, rows, registerFacts, timezone, locale);
  const storeShown = closures.some(row => row.store);
  const closuresPartial = storeClosures.status !== 'ready' || storeClosures.hasMore;
  const openStore = openStoreId ? closures.find(row => row.store && row.id === openStoreId) ?? null : null;
  const openClosure = openClosureId ? rows.find(c => c.id === openClosureId) ?? null : null;
  const print = () => setPrintRequest(value => value + 1);
  const openSheet = (shown: typeof sheet) => { setTablePrint(false); setPrinted(false); setSheet(shown); };
  // A print that has not run yet goes with its sheet (closeTable too): later it would print the page without the document.
  const closeSheet = () => { setSheet(null); setPrintRequest(0); };
  const printXReport = () => openSheet('x');
  const reportCashierRows = reportCashiers([...(user ? [user] : []), ...cashiers.map(entry => entry.tokens.user)]);
  // The register's resolver too (register-context.tsx), so a closure's names match the ones it was stamped with.
  const resolveCashierName = (id: string) => cashierNameFor(deviceCashiers(session, cashiers), id);
  const cashierName = cashierId === null ? 'Everyone' : reportCashierRows.find(row => row.id === cashierId)?.name ?? cashierId;
  // v2 scope.tsx `registerLabel` names the register on every print scope. Tally names the one register that made every order
  // or closure shown, not the one the till is at now; "This till" when that is not one known register with a name.
  const boundName = register.registerName ?? 'This till';
  const tillName = shown.length === 0 ? boundName : (registerFacts && salesRegisterName(registerFacts, shown)) ?? 'This till';
  const closuresName = closures.length === 0 && !openSession ? boundName : (registerFacts && oneRegisterName(registerFacts, [
    ...closures.map(row => namedRegister(registerFacts, row.register_id, row.store ? undefined : row)),
    ...(openSession ? [namedRegister(registerFacts, openSession.register_id)] : [])])) ?? (storeShown ? 'All registers' : 'This till');
  const printDate = (day: string) => formatClosureDate(rangeBounds({ from: day, to: day }).startIso, { timezone: 'device', locale }).date;
  const money = (amount: number) => formatMoney({ amount, currency }, locale);
  // v2 reports/context.tsx:264-288: unticked orders in the period drop out of every figure; the comparison is untouched.
  const ordersView = ordersTable(shown, { range, zone, currency, money, leftOut, cashiers: reportCashierRows, numbers });
  const leftOutNow = new Set(ordersView.rows.filter(row => leftOut.has(row.key)).map(row => row.key));
  const counted = leftOutNow.size === 0 ? shown : shown.filter(order => !leftOutNow.has(order.id));
  // #628: the replaced set comes from every loaded order and their successors, not the cashier-, untick- or period-filtered list.
  const replaced = useMemo(() => replacedOrderIds([...sales, ...successors]), [sales, successors]);
  // PARITY 176/177: joined orders use this till's cashier first, then the store's cashierId.
  const store = useMemo(() => scope === 'store' ? storeRoom(storeRead, sales, replaced, statusMode) : { orders: null, line: null }, [scope, storeRead, sales, replaced, statusMode]);
  const leftOutIds = new Set(store.orders?.flatMap(order =>
    order.storeId !== undefined && leftOutNow.has(order.key) ? [order.storeId] : []));
  const refunds = periodRefunds(refundRead, leftOutIds);
  const storeOrders = store.orders?.filter(order =>
    (cashierId === null || order.cashierRef === cashierId) && !leftOutNow.has(order.key));
  const roomOptions = { now, currency, range, preset, comparison, replaced, zone };
  const room = storeOrders ? salesRoomOf(storeOrders, { ...roomOptions, refunds }) : salesRoom(counted, roomOptions);
  // Products and categories are this till's lines until the store read carries lines (plan PR 4), so their totals,
  // shares and names are this till's too.
  const tillPeriod = storeOrders ? salesRoom(counted, roomOptions).today : room.today;
  // Store figures cover every till even when a cashier is chosen.
  const figuresName = storeOrders ? storeName : tillName;
  // Past v2, whose tables do not say it: a scope whose figures count every status ends by naming that.
  const statusNote = storeOrders && statusMode === 'all' ? ' · Every status' : '';
  // The other tables are this till's sales, or refunds, whose rows are the same in both modes.
  const tableNote = openTable === 'payments' || openTable === 'where-sold' || openTable === 'cashiers' || openTable === 'taxes' ? statusNote : '';
  // v2 `reports.panel_scope`: "{period} · {register}", on the table dialog and its printed report.
  const tableScope = `${periodName} · ${openTable === 'orders' || openTable === 'products' || openTable === 'categories' || openTable === 'brands' ? tillName : figuresName}${tableNote}`;
  const periodButton = <ReportsPeriod zone={zone} preset={preset ?? 'custom'} range={range} locale={locale} now={day} onPreset={setPeriod} onCustom={setPeriod} />;
  const chips = <ReportChips cashiers={reportCashierRows} cashierId={cashierId} onCashier={setCashierId}>
    {/* v2 `SalesScopeChips`; a sale of this till has no store status, so the chip goes with the Store scope. */}
    {scope === 'store' && <MenuChip name="status" icon={ShoppingCartCheckIcon} value={statusMode} defaultValue="done"
      choices={[{ value: 'done', label: 'Completed & processing' }, { value: 'all', label: 'Every status' }]}
      onChange={next => setStatusMode(next as ReportStatusMode)} hint="Every status adds pending and on hold" />}
    <MenuChip name="scope" value={scope} defaultValue="store"
      choices={[{ value: 'store', label: 'Store' }, { value: 'till', label: 'This till' }]}
      onChange={next => setScope(next as ReportScope)} />
    {leftOutNow.size > 0 && <LeftOutChip count={leftOutNow.size} onOpen={() => setOpenTable('orders')} onClear={clearLeftOut} />}
  </ReportChips>;
  const printButton = <PrintSummaryButton wide={wide} onPress={() => openSheet('summary')} />;
  // The donut centres read whole currency units: the amount rounded to whole units, shown with no decimals.
  const moneyWhole = (minor: number) => wholeMoney(minor, currency, locale, storeMoney);
  // One set of figures feeds each card and its table, so the two never disagree. A refused order is no sale
  // (sales-room.ts); salesRoom keeps `counted` whole, since it counts the refusals for "Not accepted".
  const sold = counted.filter(order => order.syncStatus !== 'rejected');
  const products = productFigures(sold, { currency, range, zone });
  const categories = categoryFigures(sold, catalogueProducts, { currency, range, zone });
  const brands = categoryFigures(sold, catalogueProducts, { currency, range, zone, group: 'brands' });
  // v2 panel.tsx:78-98: the Products panel's category and brand filters, 'all' until one is chosen, each offering all the period has; closing resets both.
  // A chosen one whose last sale has gone is no longer offered and counts as 'all'; the choice is kept for when the sale comes back.
  const categoryChoices = productCategoryChoices(products, catalogueProducts);
  const category = openTable === 'products' ? categoryChoices.find(row => row.value === productCategory) : undefined;
  const brandChoices = productCategoryChoices(products, catalogueProducts, 'brands');
  const brand = openTable === 'products' ? brandChoices.find(row => row.value === productBrand) : undefined;
  const panelScope = [tableScope, category?.label, brand?.label].filter(Boolean).join(' · ');
  const inCategory = category ? productsInCategory(products, catalogueProducts, category.value) : products;
  const shownProducts = brand ? productsInCategory(inCategory, catalogueProducts, brand.value, 'brands') : inCategory;
  // A card or hero that broke is tried again when a choice that changes its figures does.
  const figuresKey = [range.from, range.to, cashierId, scope, statusMode].join(':');
  const closeTable = () => { setOpenTable(null); setProductCategory('all'); setProductBrand('all'); setPrintRequest(0); };
  const table = openTable === 'payments' ? paymentsTable(room.today, money, numbers)
    : openTable === 'products' ? productsTable(tillPeriod, shownProducts, money, !!(category || brand), numbers)
    : openTable === 'categories' ? categoriesTable(tillPeriod, categories, money, 'categories', numbers)
    : openTable === 'brands' ? categoriesTable(tillPeriod, brands, money, 'brands', numbers)
    : openTable === 'cashiers' ? cashiersTable(room.today, reportCashierRows, money, numbers)
    : openTable === 'taxes' ? taxesTable(room.today, money, numbers)
    : openTable === 'where-sold' ? whereSoldTable(room.today, money, numbers)
    : openTable === 'refunds' && storeOrders && refunds.state === 'day' ? refundsByDayTable(refunds.rows, refunds.notCounted, { money, zone, numbers, multiDay })
    : openTable === 'refunds' && storeOrders && refunds.state === 'order-day' ? refundsTable(storeOrders, { range, zone, currency, money, numbers })
    : openTable === 'orders' ? ordersView : null;
  const summaryScope = `${periodName} · ${figuresName} · ${cashierName}${statusNote}`;
  // The sheet and the print both take their document from here, so they cannot differ.
  const documentOf = (shown: Closure | 'x' | 'summary', preview = false) => {
    if (shown === 'summary') return <SalesSummaryPrint storeName={storeName} scope={summaryScope} period={room.today} preview={preview}
      zone={zone}
      date={range.from === range.to ? printDate(range.from) : `${printDate(range.from)} – ${printDate(range.to)}`} money={minor => money(minor) ?? ''} locale={locale} cashierName={resolveCashierName} />;
    const common = { storeName, currency, locale, resolveCashierName, preview };
    // A closure without a stamped name says "This till", as the list and the CSV do; the X-report is the bound register's.
    if (shown !== 'x') return <ClosurePrint {...common} registerName="This till" closure={shown} copy />;
    return register.session && <ClosurePrint {...common} registerName={boundName} kind="x" closure={register.session} expected={register.expected} />;
  };
  const sheetText = sheet === 'summary' ? { title: 'Sales summary', printLabel: 'Print summary', description: summaryScope }
    : sheet === 'x' ? { title: 'X-report', printLabel: 'Print X-report', description: boundName }
    : { title: 'Closure', printLabel: 'Print closure', description: String(sheet?.breakdowns.register_name || 'This till') };
  const downloadCsv = (csv: string, filename: string) => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!orders) return;
    // From the comparison's first day through the period's last.
    const salesSubscription = orders.find({ selector: { createdAt: { $gte: since, $lt: bounds.endIso } } }).$
      .subscribe(docs => setSales(docs.map(doc => doc.toMutableJSON())));
    const collection: RxCollection<Closure> = orders.database.collections.closures;
    const closuresSubscription = collection.find().$.subscribe(docs => setRows(docs.map(doc => doc.toMutableJSON())));
    return () => { salesSubscription.unsubscribe(); closuresSubscription.unsubscribe(); };
  }, [orders, since, bounds.endIso]);

  const refusedIds = sales.filter(order => order.syncStatus === 'rejected').map(order => order.id).join(',');
  useEffect(() => {
    if (!orders || !refusedIds) { setSuccessors([]); return; }
    const subscription = orders.find({ selector: { saleId: { $in: refusedIds.split(',') } } }).$.subscribe(docs => setSuccessors(docs.map(doc => doc.toMutableJSON())));
    return () => subscription.unsubscribe();
  }, [orders, refusedIds]);
  // A store closure's panel goes with its row, and does not come back with it.
  useEffect(() => { if (openStoreId && !openStore) setOpenStoreId(null); }, [openStoreId, openStore]);
  // An X-report's sheet closes when the session it shows ends.
  useEffect(() => { if (sheet === 'x') closeSheet(); }, [register.session?.id]);
  // An X-report's and a closure's hold the expected cash, so they close when the right to see it goes.
  useEffect(() => { if (register.blind && sheet && sheet !== 'summary') closeSheet(); }, [register.blind]);
  const refundsGone = openTable === 'refunds' && (!storeOrders || refunds.state === 'unknown');
  useEffect(() => { if (refundsGone) closeTable(); }, [refundsGone]);
  useEffect(() => {
    if (!printRequest) return;
    // Portal publishes to its host in an effect; print after that DOM update.
    const timer = setTimeout(() => {
      const failure = printReceipt('report');
      if (failure) toast({ type: 'error', title: failure });
      else setPrinted(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [printRequest]);

  return (
    <View className="flex-1 bg-background" dataSet={reprint ? { print: 'hide' } : undefined}>
      {/* v2 bar.tsx `Bar`: ManagementBar with the scope title at the row's start and the bell and avatar at its end, in
          both rooms; Closures puts an arrow back to Sales before the title. v2's title is a menu (chevron) choosing the
          store and register; Tally has no store or register directory, so the title is plain text with no menu. */}
      <AreaToolbar area="reports" title="Reports" onBack={onBack} titleSlot={reportsRoom === 'closures'
        ? <View testID="closures-bar" className="min-w-0 shrink flex-row items-center gap-2">
            <IconButton testID="reports-back-sales" variant="ghost" accessibilityLabel="Sales" onPress={() => setReportsRoom('sales')}>
              <ArrowLeftIcon size={20} />
            </IconButton>
            <Text testID="closures-title" numberOfLines={1} className="min-w-0 shrink font-semibold text-foreground">
              {`${storeName} · ${closuresName}`}
            </Text>
          </View>
        : <Text testID="reports-title" numberOfLines={1} className="min-w-0 shrink font-semibold text-foreground">{`${storeName} · ${storeOrders ? 'All registers' : tillName}`}</Text>} />
      {reportsRoom === 'closures' ? <>
        {/* Keyed: without the keys React keeps one scroll view for both rooms, and its position with it. */}
        <ScrollView key="closures" testID="reports-closures-room" contentContainerClassName={ROOM[gutter]}>
          {/* v2 reports/index.tsx `renderScopeRow`: the date and the cashier chip, then Export CSV at the right. */}
          <View testID="closures-scope-row" className="flex-row flex-wrap items-center gap-2">
            <View className="shrink-0"><ReportsPeriod zone={zone} preset={typeof closuresPeriod === 'string' ? closuresPeriod : 'custom'} range={closuresRange} locale={locale} now={day} onPreset={setClosuresPeriod} onCustom={setClosuresPeriod} /></View>
            <View className="min-w-0 flex-1">
              <ReportChips testID="closures-cashier" allLabel="All cashiers" cashiers={reportCashierRows} cashierId={closuresCashier} onCashier={setClosuresCashier} />
            </View>
            {/* v2 `ClosuresExportButton`: the CSV holds closures, so with Open selected there is nothing to export. */}
            {/* It has Expected and Difference, so a blind cashier gets none. */}
            {!register.blind && <ClosuresExportButton disabled={closureFilter === 'open'}
              onPress={() => {
                downloadCsv(closuresCsv(closures, currency, deviceCashiers(session, cashiers), storeName), `closures-${closuresRange.from}-${closuresRange.to}.csv`);
                if (closuresPartial) toast({ type: 'info', title: 'The file holds only the closures loaded so far.' });
              }} />}
          </View>
          <ListErrorBoundary resetKey={[closuresRange.from, closuresRange.to, closuresCashier, closureFilter].join(':')}>{() => <View testID="reports-closures" className="gap-2">
            {/* v2 feeds the strip every row and open session, whatever the All / Open / Closed tab shows. */}
            <ClosureStats rows={closures} openSession={openSession} blind={register.blind} currency={currency} locale={locale} partial={closuresPartial} />
            <ClosureList
              rows={closures}
              sessionRows={<SessionCard currency={currency} locale={locale} resolveCashierName={resolveCashierName} onPrintXReport={printXReport} />}
              openSessions={openSession ? 1 : 0}
              blind={register.blind}
              today={today}
              currency={currency}
              locale={locale}
              resolveCashierName={resolveCashierName}
              onOpen={closure => (closure.store ? setOpenStoreId : setOpenClosureId)(closure.id)}
              read={{ status: storeClosures.status, hasMore: storeClosures.hasMore, onMore: () => { void storeClosures.loadMore(); } }}
              filter={closureFilter}
              onFilterChange={setClosureFilter}
            />
          </View>}</ListErrorBoundary>
        </ScrollView>
      </> : <>
        {/* Above the room, so a broken table's bar is seen; Dismiss closes the table. */}
        {openTable && table && <ListErrorBoundary key={openTable} onDismiss={closeTable}>{() => <SalesTable table={table} scope={panelScope} onClose={closeTable} onPrint={() => { setTablePrint(true); print(); }}
          filters={openTable === 'products' && categoryChoices.length + brandChoices.length > 0 && <>
            {categoryChoices.length > 0 && <MenuChip testID="detail-panel-category" name="category"
            icon={FolderIcon} value={category?.value ?? 'all'} defaultValue="all" onChange={setProductCategory}
            choices={[{ value: 'all', label: 'All categories' }, ...categoryChoices]} />}
            {brandChoices.length > 0 && <MenuChip testID="detail-panel-brand" name="brand"
            icon={TagIcon} value={brand?.value ?? 'all'} defaultValue="all" onChange={setProductBrand}
            choices={[{ value: 'all', label: 'All brands' }, ...brandChoices]} />}
          </>}
          ticks={openTable === 'orders' ? { leftOut, onInclude: includeOrders } : undefined}
          onExport={() => downloadCsv(salesTableCsv(table), `sales-${openTable}${tableNote && '-every-status'}-${range.from}-${range.to}.csv`)} />}</ListErrorBoundary>}
        <ScrollView key="sales" testID="reports-sales-room" contentContainerClassName={ROOM[gutter]}>
        <TillStrip orders={orders} currency={currency} locale={locale} resolveCashierName={resolveCashierName}
          onPrintXReport={printXReport} onReprint={openSheet} onOpenClosure={closure => setOpenClosureId(closure.id)}
          onOpenClosures={() => setReportsRoom('closures')} />
        {/* v2 `SalesScope` in its `ScopeRow`: wide, the date, the chips, then Print summary; a phone puts the date and
            Print summary on one row above the chips. */}
        {wide
          ? <View testID="reports-scope-strip" className="flex-row items-center gap-2">
              <View className="shrink-0">{periodButton}</View>
              <View className="min-w-0 flex-1">{chips}</View>
              <View className="shrink-0 items-end">{printButton}</View>
            </View>
          : <View testID="reports-scope-strip" className="gap-2">
              <View className="flex-row items-center justify-between gap-2">{periodButton}{printButton}</View>
              {chips}
            </View>}
        <ListErrorBoundary resetKey={`${figuresKey}:${compare}`}>{() => <ReportsHero today={room.today} previous={room.yesterdaySoFar} comparisonLabel={`vs ${comparisonName}`}
          money={minor => money(minor) ?? ''} onOpenOrders={() => setOpenTable('orders')}
          compareChip={<CompareChip compare={compare} onCompare={setCompare} weekday={weekday}
            fixed={multiDay ? `vs ${comparisonName}` : undefined} />}
          toggle={room.hours.length > 0 && <View className={wide ? 'w-72' : 'w-full'}>
            <Segmented testID="hero-chart-toggle" label="Chart view" value={chartView}
              segments={[{ value: 'hour', label: multiDay ? 'By day' : 'By hour' }, { value: 'run', label: 'Running total' }]}
              onChange={value => setChartView(value as typeof chartView)} />
          </View>}
          chart={<HourlyBars hours={room.hours} money={minor => money(minor) ?? ''} comparisonName={chartName}
            nowKey={nowKey} live={live} view={chartView} />}>
          {store.line && <Text testID="hero-store-line">{store.line}</Text>}
          {/* Dated refunds count when given. Only stores without dates need the order-day explanation. */}
          {storeOrders && room.today.refundedMinor > 0 && <Text testID="hero-refunded">{
            `Refunded: ${money(room.today.refundedMinor) ?? ''}${room.today.refundsByDay ? '' : " · counted on each order's day"}`}</Text>}
          {room.today.pending > 0 && <Text>{`Waiting to sync: ${room.today.pending}`}</Text>}
          {room.today.rejected > 0 && <Text testID="hero-not-accepted">{`Not accepted by the store: ${room.today.rejected}${
            room.today.rejectedCashMinor > 0 ? ` · ${money(room.today.rejectedCashMinor) ?? ''} cash taken` : ''}`}</Text>}
          {room.today.count === 0 && <Text>{preset === 'today' ? 'No sales yet today.' : 'No sales in this period.'}</Text>}
        </ReportsHero>}</ListErrorBoundary>
        <ReportCards resetKey={figuresKey} period={room.today} linePeriod={tillPeriod} lineSource={storeOrders ? tillName : undefined} money={minor => money(minor) ?? ''} moneyWhole={moneyWhole} onOpenTable={setOpenTable} cashiers={reportCashierRows} products={products}
          categories={categories} brands={brands} allLeftOut={ordersView.rows.length > 0 && leftOutNow.size === ordersView.rows.length} refundsRead={!!storeOrders} />
        </ScrollView>
      </>}
      {openClosure && <ListErrorBoundary key={openClosure.id} onDismiss={() => setOpenClosureId(null)}>
        <ClosurePanel closure={openClosure} storeName={storeName} currency={currency} locale={locale} blind={register.blind} resolveCashierName={resolveCashierName} onReprint={openSheet} onClose={() => setOpenClosureId(null)} />
      </ListErrorBoundary>}
      {/* The library's panel, for what this till does not hold: no print and no recount. A blind till gets no expected cash. */}
      {openStore?.store && <ListErrorBoundary key={`store-${openStore.id}`} onDismiss={() => setOpenStoreId(null)}>
        <StoreClosurePanel currency={currency} timezone={timezone} online={online} scope={`${storeName} · ${openStore.breakdowns.register_name}`} onClose={() => setOpenStoreId(null)}
          state={{ loading: false, error: undefined, refetch: async () => {},
            closure: register.blind ? { ...openStore.store, expected: undefined, variance: undefined, corrections: undefined } : openStore.store }} />
      </ListErrorBoundary>}
      {sheet && <PrintSheet testID="reports-print-sheet" {...sheetText} printed={printed}
        onPrint={print} onClose={closeSheet}>{documentOf(sheet, true)}</PrintSheet>}
      {reprint && <Portal name="closure-reprint">
        {reprint === 'table'
          ? table && <SalesTablePrint zone={zone} table={table} storeName={storeName} scope={panelScope} locale={locale} />
          : documentOf(reprint)}
      </Portal>}
    </View>
  );
}
