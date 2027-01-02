import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Platform, Pressable, ScrollView, View, useWindowDimensions, type ViewProps } from 'react-native';
import { Circle, Line, Path } from 'react-native-svg';
import type { Customer, CustomerPage } from '@tallyui/core';
import { Avatar, Button, IconButton, Loader, SearchInput, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text, Tooltip, TooltipContent, TooltipTrigger, addressLines, createSvgIcon } from '@tallyui/components';
import { useAreaColumns, visibleAreaColumns } from '../lib/area-columns';
import type { AreaColumn } from '../lib/area-columns';
import { loadAreaSort, saveAreaSort } from '../lib/area-sort';
import { customerErrorMessage } from '../lib/customers/customer-error';
import { CUSTOMERS_PAGE_SIZE, type CustomerSource } from '../lib/customers/customer-source';
import { DEFAULT_CUSTOMER_SORT, customerInitials, sortCustomers, storeSort } from '../lib/customers/customer-table';
import type { CustomerSort, CustomerSortField } from '../lib/customers/customer-table';
import { NARROW_WIDTH } from '../lib/layout/wide';
import { usePointer } from '../lib/layout/pointer';
import { useNearEnd } from '../lib/near-end';
import { dayLabel } from '../lib/orders/order-days';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { useSearchTerm } from '../lib/search-term';
import { ariaSort, nextSort } from '../lib/table-sort';
import { toast } from '../lib/toast/toast';
import { AddCustomerDialog } from './add-customer-dialog';
import { EditCustomerDialog } from './edit-customer-dialog';
import { AreaDisplayOptions } from './area-display-options';
import { AreaToolbar, useAreaGutter } from './area-header';
import { EmptyState } from './empty-state';
import { useResizableHeads } from './resizable-heads';
import { SortHead } from './sort-head';
import { CaptionRowInset, TableCount, TableSurface } from './table-surface';
import { ListErrorBoundary } from './inline-error-boundary';

// The customer picker's floor (components/customer-picker.tsx:46); the store search is online. Below it the
// screen shows the store's default list, search(''), as the picker does and as v2's Customers screen opens.
const MIN_QUERY_CHARS = 2;

export type CustomersColumnId = 'avatar_url' | 'id' | 'first_name' | 'last_name' | 'email' | 'role' | 'username' | 'billing' | 'shipping' | 'date_created_gmt' | 'date_modified_gmt';
// v2's customers columns (ui-settings/initial-settings.json `customers.columns`) that a store Customer carries, in
// v2's order with its keys, `show` and labels (use-ui-label.ts); date_created_gmt reads Customer.createdAt
// (connector-woocommerce sets it from the store's date_created_gmt), date_modified_gmt modifiedAt. Not offered: Actions.
export const CUSTOMERS_COLUMNS: readonly AreaColumn<CustomersColumnId>[] = [
  { id: 'avatar_url', label: 'Image', visible: true },
  { id: 'id', label: 'ID', visible: false },
  { id: 'first_name', label: 'First Name', visible: true },
  { id: 'last_name', label: 'Last Name', visible: true },
  { id: 'email', label: 'Email', visible: true },
  { id: 'role', label: 'Role', visible: false },
  { id: 'username', label: 'Username', visible: false },
  { id: 'billing', label: 'Billing Address', visible: true },
  { id: 'shipping', label: 'Shipping Address', visible: false },
  { id: 'date_created_gmt', label: 'Date Created', visible: true },
  { id: 'date_modified_gmt', label: 'Date Modified', visible: false },
];
// Each column's width in the row's flex layout.
const COLUMN_CLASS: Partial<Record<CustomersColumnId, string>> = {
  avatar_url: 'w-16 flex-none', email: 'flex-[2]', billing: 'flex-[2]', shipping: 'flex-[2]',
};
// v2's cell (components/src/table/index.tsx:129 `justify-center px-3 py-1.5`) and head at ResizeHead's 44 px `min-h-row`
// (core data-table/resize.tsx:40), as coupons-screen.tsx's CELL and HEAD.
const CELL = 'justify-center px-3 py-1.5';
const HEAD = 'min-h-11 justify-center px-3';
const cell = (id: CustomersColumnId, extra = '') => [CELL, COLUMN_CLASS[id], extra].filter(Boolean).join(' ');
// v2 draws skeletonCount(height, 48) rows, at most SKELETON_MAX_ROWS = 12 (components/src/skeleton/index.tsx:22-27).
// Nothing here measures the card, so the app draws the cap and clips it; a 1280×800 card is taller than 12 × 48.
const SKELETON_ROWS = Array.from({ length: 12 }, (_, i) => i);
// v2's Skeleton shape="line" (`h-5`, `bg-muted rounded-lg`, skeleton/index.tsx:8,18) at w-3/4 (data-table/skeleton.tsx:59-62).
export const BAR = 'h-5 w-3/4 rounded-lg bg-muted';
// The columns the header sorts (customer-table.ts sorts the loaded rows on these): all but v2's `disableSort` ones
// (initial-settings.json customers.columns: avatar_url, billing, shipping).
function sortable(id: CustomersColumnId): id is CustomerSortField {
  return id !== 'avatar_url' && id !== 'billing' && id !== 'shipping';
}

function customerCell(id: CustomersColumnId, c: Customer, now: Date, style: ViewProps['style'], zone?: string): JSX.Element {
  const className = cell(id);
  switch (id) {
    // v2 cells/avatar.tsx:19-23 draws size="lg", which is v2's size-10 (components/src/avatar/index.tsx:45): TallyUI's md, h-10.
    case 'avatar_url': return <TableCell key={id} className={className}><Avatar size="md" fallback={customerInitials(c)} /></TableCell>;
    case 'id': return <TableCell key={id} style={style} className={className}><Text>{c.id}</Text></TableCell>;
    case 'first_name': return <TableCell key={id} style={style} className={className}><Text>{c.firstName ?? ''}</Text></TableCell>;
    case 'last_name': return <TableCell key={id} style={style} className={className}><Text>{c.lastName ?? ''}</Text></TableCell>;
    case 'email': return <TableCell key={id} style={style} className={className}><Text testID={c.email ? `customer-email-${c.email}` : undefined}>{c.email ?? ''}</Text></TableCell>;
    case 'role':
    case 'username': return <TableCell key={id} style={style} className={className}><Text>{c[id] ?? ''}</Text></TableCell>;
    case 'billing':
    case 'shipping':
      return <TableCell key={id} style={style} className={cell(id, 'gap-0.5')}>
        {addressLines(c[id] ?? {}, { showName: true }).map((line, i) => <Text key={i}>{line}</Text>)}
      </TableCell>;
    // v2 customers/cells/date.tsx:18 leaves a missing date empty.
    case 'date_created_gmt': return <TableCell key={id} style={style} className={className}><Text>{(c.createdAt && dayLabel(c.createdAt, now, zone)) || ''}</Text></TableCell>;
    case 'date_modified_gmt': return <TableCell key={id} style={style} className={className}><Text>{(c.modifiedAt && dayLabel(c.modifiedAt, now, zone)) || ''}</Text></TableCell>;
  }
}

const ChevronRightIcon = createSvgIcon('ChevronRightIcon', () => <><Line x1={9} y1={6} x2={15} y2={12} /><Line x1={15} y1={12} x2={9} y2={18} /></>);
const AddCustomerIcon = createSvgIcon('AddCustomerIcon', () => <><Circle cx={9} cy={8} r={4} />
  <Path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7" /><Line x1={19} y1={8} x2={19} y2={14} /><Line x1={16} y1={11} x2={22} y2={11} /></>);

export interface CustomersScreenProps {
  /** null when the store is not connected or the connector cannot search customers. */
  source: CustomerSource | null;
  onBack(): void;
  /** Why this cashier cannot add customers; undefined when they can (lib/auth/capabilities.ts). */
  createBlockedReason: string | undefined;
  /** The cashier has edit_users (lib/auth/capabilities.ts); defaults to false. */
  canEditCustomers?: boolean;
  /** Why this cashier cannot edit customers; undefined when they can (lib/auth/capabilities.ts). */
  editBlockedReason?: string;
  /** The store's base country, where a new address starts. */
  defaultCountry?: string;
}

// A new first page (`list`) starts at the top of the same mounted list, so the pressed head keeps the keyboard focus.
function CustomersList({ list, onEndReached, children }: { list?: number; onEndReached(): void; children: ReactNode }) {
  const scroll = useRef<ScrollView>(null);
  const nearEnd = useNearEnd(onEndReached, list);
  useLayoutEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [list]);
  return <ScrollView ref={scroll} testID="customers-body" {...nearEnd}>{children}</ScrollView>;
}

export function CustomersScreen({ source, onBack, createBlockedReason, canEditCustomers = false, editBlockedReason, defaultCountry }: CustomersScreenProps): JSX.Element {
  const { term, query, type, set } = useSearchTerm('customers');
  const [results, setResults] = useState<Customer[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [list, setList] = useState<number>(); // The generation that read the first page on the screen.
  const [more, setMore] = useState<'loading' | 'failed'>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  // Restore the last sort even when its column is hidden.
  const [sort, setSort] = useState<CustomerSort>(() =>
    loadAreaSort('customers', CUSTOMERS_COLUMNS.map(column => column.id).filter(sortable), DEFAULT_CUSTOMER_SORT));
  const sortBy = (field: CustomerSortField) => {
    const next = nextSort(sort, field);
    setSort(next);
    saveAreaSort('customers', next);
    // The store has no ID order, but a first page on its way would still answer the press before this one.
    if (!request.current.all && (!request.current.held || storeSort(next, source?.sorts))) load({ order: storeSort(next, source?.sorts) });
  };
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const opening = useRef(0); // The last form asked for: a customer's late answer for an older one changes nothing.
  const [reading, setReading] = useState<string>(); // The customer that press is reading: its row's chevron spins.
  const canOpen = canEditCustomers === true && source?.update !== undefined;
  const openBlocked = !canOpen && source?.update ? editBlockedReason : undefined; // v2 cells/actions.tsx:25; without `update` the rights are not why.
  const [settings, setSettings] = useAreaColumns('customers', CUSTOMERS_COLUMNS);
  // The list's one generation (`n`): an answer to an older one changes nothing. It is to hold `pages` pages; `read` of them
  // were read, `all` once the last one was. `held` is how many the screen shows: 0 until the first page of a new search or
  // order and while the list is empty, and a save keeps it.
  const request = useRef({ n: 0, source, asked: '', order: undefined as ReturnType<typeof storeSort>, held: 0, pages: 1, rows: [] as Customer[], read: 0, total: undefined as number | undefined, all: false });
  const { width } = useWindowDimensions();
  // v2 picks the row by pointer (list-frame/index.tsx:158); the search placeholders follow the row they stand in for.
  const pointer = usePointer();
  const touchRows = width < NARROW_WIDTH || pointer === 'coarse';
  // v2's page gutter (ground.ts:46-72): the bar, the table card and this page's notes share 12 in a window, 16 on a phone.
  const gutter = useAreaGutter();

  // '' is the default list; one typed character keeps it rather than loading it again.
  const asked = query.length < MIN_QUERY_CHARS ? '' : query;

  useLayoutEffect(() => { // Before a scroll can reach loadMore with the new search and the old page.
    setResults([]); setTotal(null); load({ source, asked, order: storeSort(sort, source?.sorts) });
  }, [source, asked, attempt]);

  // The next generation. With `first` it starts a list at page 1; without, it reads the same pages of the same list again.
  function load(first?: Partial<typeof request.current>) {
    request.current = { ...request.current, n: request.current.n + 1, rows: [], read: 0, total: undefined, all: false, ...(first && { ...first, held: 0, pages: 1 }) };
    setMore(undefined);
    setError(undefined);
    setSearching(true);
    readPages();
  }
  function retry() { setAttempt(n => n + 1); } // A late create calls an old render's: the effect loads what is on the screen now.
  // Reads the generation's next page once the one before it was read, up to `pages`; the screen takes them in one step.
  function readPages(mine = request.current, rows = mine.rows, page = mine.read + 1) {
    const { source, asked, order } = mine;
    if (!source) return setSearching(false);
    (source.searchPage ? order ? source.searchPage(asked, page > 1 ? page : undefined, order) : page > 1 ? source.searchPage(asked, page) : source.searchPage(asked)
      : (order ? source.search(asked, order) : source.search(asked)).then((customers): CustomerPage => ({ customers }))).then(({ customers, total = mine.total }) => {
      if (mine !== request.current) return;
      const got = [...new Map([...rows, ...customers].map(c => [c.id, c])).values()];
      Object.assign(mine, { total, all: !customers.length || (total === undefined ? customers.length !== CUSTOMERS_PAGE_SIZE : page * CUSTOMERS_PAGE_SIZE >= total) });
      if (!mine.all && page < mine.pages) return readPages(mine, got, page + 1);
      setResults(got); setTotal(total ?? null); if (!mine.held) setList(mine.n);
      Object.assign(mine, { rows: got, read: page, held: got.length && page });
      setMore(undefined); setSearching(false);
    }, cause => {
      if (mine === request.current) { setSearching(false); if (mine.held) setMore('failed'); else setError(customerErrorMessage(cause, 'search')); }
    });
  }
  function loadMore(retrying = false) {
    const mine = request.current;
    if (!mine.source?.searchPage || !mine.held || mine.source !== source || mine.asked !== asked || (more === 'failed' && !retrying)) return;
    const reading = mine.read < mine.pages && !retrying;
    mine.pages = mine.held + 1; // Pages on their way are followed by this one; a complete list asks for it if a save finds more.
    if (reading || mine.all) return;
    setMore('loading');
    readPages();
  }
  function clear() { set(''); }
  // v2 edits the latest record (getLatest()); a stale search row would overwrite newer store data on Save.
  async function openCustomer(row: Customer) {
    const mine = ++opening.current;
    setReading(source?.get ? row.id : undefined);
    if (!source?.get) { setEditing(row); return; }
    try {
      const fresh = await source.get(row.id);
      if (mine !== opening.current) return;
      setReading(undefined);
      if (fresh) setEditing(fresh);
      else toast({ type: 'error', title: 'Customer not found', description: 'The store no longer has this customer.' });
    } catch (cause) {
      if (mine !== opening.current) return;
      setReading(undefined);
      toast({ type: 'error', title: 'Could not open customer', description: customerErrorMessage(cause, 'search') });
    }
  }
  const shown = sortCustomers(results, sort);
  // The columns the display options leave on, in the area's order.
  const columns = visibleAreaColumns(CUSTOMERS_COLUMNS, settings);
  const resize = useResizableHeads(columns.map(({ id }) => id).filter(id => id !== 'avatar_url'));
  const now = new Date();
  const zone = useStoreZone();
  const openButton = (c: Customer) => <IconButton testID="customer-open-button" accessibilityLabel="Open customer" accessibilityHint={openBlocked} variant="ghost" size="sm"
    disabled={!canOpen} aria-busy={reading === c.id} onPress={() => { void openCustomer(c); }}>
    {reading === c.id ? <Loader size="sm" testID={`customers-row-reading-${c.id}`} /> : <ChevronRightIcon size={16} />}</IconButton>;

  const header = (
    <TableHeader><TableRow>
      {columns.map(({ id, label }) => <TableHead key={id} {...resize.head(id, label)} {...(sortable(id) && ariaSort(sort, id))} className={`${HEAD} ${COLUMN_CLASS[id] ?? ''}`}>
        {/* v2 hides the avatar column's label (`hideLabel`); the sortable heads are v2's (sort-head.tsx). */}
        {id === 'avatar_url' ? null : sortable(id)
          ? <SortHead id={id} label={label} sort={sort} chevronTestID="customers-sort-chevron" onSort={() => sortBy(id)} />
          : <Text numberOfLines={1}>{label}</Text>}
        {resize.handle('customers', id, label)}
      </TableHead>)}
      <TableHead className={`${HEAD} w-16 flex-none`} />
    </TableRow></TableHeader>
  );

  const body = (): ReactNode => error ? (
    <View className="gap-2 p-4">
      <Text testID="customers-error" accessibilityRole="alert" className="text-destructive">{error}</Text>
      <Button testID="customers-retry" variant="outline" onPress={retry}><Text>Try again</Text></Button>
    </View>
  ) : searching && results.length === 0 ? (
    // v2 customers/index.tsx:96 and data-table/skeleton.tsx:31-70,79-120: the header stays over placeholder rows, one
    // line per visible column, in a body that clips; a phone (v2's coarse pointer) has no header.
    <View testID="customers-skeleton" accessibilityLabel="Searching…" aria-busy className="flex-1 overflow-hidden">
      {touchRows ? SKELETON_ROWS.map(i => (
        <View key={i} testID={`customers-skeleton-row-${i}`} className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2">
          <View className="h-12 w-12 rounded-full bg-muted" />
          <View className="flex-1 gap-1"><View className={BAR} /><View className="h-5 w-1/2 rounded-lg bg-muted" /></View>
        </View>
      )) : <Table className={resize.className}>{header}<TableBody>
        {SKELETON_ROWS.map(i => <TableRow key={i} testID={`customers-skeleton-row-${i}`}>
          {columns.map(({ id }) => <TableCell key={id} style={resize.style(id)} className={cell(id)}><View testID="customers-skeleton-bar" className={BAR} /></TableCell>)}
          <TableCell className={`${CELL} w-16 flex-none`}><View testID="customers-skeleton-bar" className={BAR} /></TableCell>
        </TableRow>)}
      </TableBody></Table>}
    </View>
  ) : results.length === 0 ? (
    <EmptyState kind={asked ? 'no-results' : 'empty'} title={asked ? 'No customers match your search' : 'No customers yet'} description={asked ? undefined : 'Customers you add, and anyone who buys from you, will appear here.'} action={asked ? { label: 'Clear search', onPress: clear } : undefined} />
  ) : (
      // A phone row is v2's ListRow (list-row/index.tsx:31,54-65): min-h-14 px-3 py-2, a min-w-0 body, a one-line regular-weight name over a text-sm email.
      <CustomersList list={list} onEndReached={loadMore}>
        {touchRows ? shown.map(c => {
          // v2 customers/row.tsx:48: the city and the country code, without a part that is empty.
          const place = [c.billing?.city, c.billing?.country].map(part => part?.trim()).filter(Boolean).join(', ');
          return <Pressable key={c.id} testID={`customers-row-${c.id}`} className="min-h-14 flex-row items-center gap-3 border-b border-border px-3 py-2"
            disabled={!canOpen} aria-busy={reading === c.id} onPress={() => { void openCustomer(c); }} accessibilityRole="button">
            <Avatar size="lg" fallback={customerInitials(c)} />
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-foreground">{c.name}</Text>
              {c.email ? <Text testID={`customer-email-${c.email}`} numberOfLines={1} className="text-sm text-muted-foreground">{c.email}</Text> : null}
            </View>
            {place ? <Text testID={`customers-row-place-${c.id}`} numberOfLines={1} className="max-w-[33%] text-sm text-muted-foreground">{place}</Text> : null}
            {/* v2 customers/row.tsx:27-35,50: the row opens the customer and ends in chevronRight. */}
            {reading === c.id ? <Loader size="sm" testID={`customers-row-reading-${c.id}`} className="text-muted-foreground" />
              : <ChevronRightIcon testID={`customers-row-chevron-${c.id}`} size={16} className="text-muted-foreground" />}
          </Pressable>;
        }) : <Table className={resize.className}>
          {header}
          <TableBody>
            {shown.map(c => <TableRow key={c.id} testID={`customers-row-${c.id}`}>
              {columns.map(({ id }) => customerCell(id, c, now, resize.style(id), zone))}
              <TableCell className={`${CELL} w-16 flex-none`}>
                {openBlocked === undefined ? openButton(c) : <Tooltip><TooltipTrigger asChild><Pressable testID="customer-open-trigger" role="none" tabIndex={-1}>{openButton(c)}</Pressable></TooltipTrigger>
                  <TooltipContent><Text>{openBlocked}</Text></TooltipContent></Tooltip>}
              </TableCell>
            </TableRow>)}
          </TableBody>
        </Table>}
        {more === 'loading' && <View testID="customers-page-spinner" className="items-center justify-center bg-card p-2"><Loader /></View>}
        {more === 'failed' && <>
          <Text>More customers couldn't be loaded.</Text>
          <Button testID="customers-more-retry" disabled={searching} onPress={() => request.current.read ? loadMore(true) : load()}><Text>Try again</Text></Button>
        </>}
      </CustomersList>
  );
  const listing = !error && results.length > 0;
  const addButton = <IconButton testID="customers-add-button" accessibilityLabel="Add new customer" variant="ghost" accessibilityHint={createBlockedReason}
    disabled={createBlockedReason !== undefined} onPress={() => { opening.current++; setReading(undefined); setAdding(true); }}><AddCustomerIcon size={20} /></IconButton>;

  return (
    <View testID="screen-customers" className="flex-1 bg-background">
      <AreaToolbar area="customers" title="Customers" onBack={onBack}
        search={source ? <SearchInput testID="search-customers" value={term} onChangeText={type} placeholder="Search Customers" /> : null}>
        {source ? createBlockedReason === undefined ? Platform.OS === 'web' ? <Tooltip>
          <TooltipTrigger asChild>{addButton}</TooltipTrigger>
          <TooltipContent side="bottom"><Text>Add new customer</Text></TooltipContent>
        </Tooltip> : addButton : <Tooltip>
          {/* v2 customers/index.tsx:162-181: an allowed add button's tooltip reads common.add_new_customer, "Add new
              customer", on the web only (showOnNative is false). A greyed add button says why in its tooltip. The disabled button takes
              no pointer (web:pointer-events-none), so a wrapper takes the hover, as v2's capability-tooltip.tsx:17-23. Below the
              bar, where v2's Radix flips it: TallyUI clamps a top tooltip onto the button, which closes it under the pointer. */}
          <TooltipTrigger asChild><Pressable testID="customers-add-trigger" role="none" tabIndex={-1}>{addButton}</Pressable></TooltipTrigger>
          <TooltipContent side="bottom"><Text>{createBlockedReason}</Text></TooltipContent>
        </Tooltip> : null}
        {/* v2's order: add, then the settings icon, then the bell and the avatar. */}
        <AreaDisplayOptions area="customers" columns={CUSTOMERS_COLUMNS} settings={settings} onChange={setSettings} />
      </AreaToolbar>
      {source ? <>
        <TableSurface testID="customers-table-surface"><ListErrorBoundary resetKey={`${query}:${searching}`}>{body}</ListErrorBoundary></TableSurface>
        {/* The store's count of every match, when it gives one (v2 data-table/footer.tsx:58-63). */}
        {listing ? <CaptionRowInset><TableCount shown={shown.length} total={total} active={searching || more === 'loading'} onSync={retry} /></CaptionRowInset> : null}
        {adding ? <AddCustomerDialog source={source} defaultCountry={defaultCountry} onSavedLate={retry} onClose={() => { setAdding(false); retry(); }} /> : null}
        {/* Every save starts a new generation: the store may have moved the customer, and an answer on its way may hold the old values. */}
        {editing && source?.update ? <EditCustomerDialog customer={editing} get={source.get} update={source.update} defaultCountry={defaultCountry}
          onClose={() => setEditing(null)} onSaved={saved => { setResults(rows => rows.map(old => old.id === saved.id ? saved : old)); load(); }} /> : null}
      </> : <Text testID="customers-unavailable" className={`py-4 text-muted-foreground ${gutter}`}>Customers show once the store is connected.</Text>}
    </View>
  );
}
