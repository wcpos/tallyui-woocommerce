import { createWooCommerceConnector } from '@tallyui/connector-woocommerce';
import { errorKind, type ServerCapabilities, type SyncContext, type SyncNotice, type TallyConnector } from '@tallyui/core';
import {
  createRequestMetrics, createTallyDatabase, DEFAULT_SYNC_CADENCE_PRESET, meteredFetch, persistRequestMetrics, readSyncCadence,
  REQUEST_METRICS_COLLECTION, replicationGeneration, requestMetricsCollection, resetCollection, startCatalogueReconcile, startReplication,
  startSyncCadence, SYNC_CADENCE_COLLECTION, SYNC_CADENCE_PRESETS, syncCadence$, syncCadenceCollection,
} from '@tallyui/database';
import type {
  RequestMetrics, RequestMetricsCollection, SyncCadenceCollection, SyncCadenceRunner, TallyDatabase,
  TallyReplicationState,
} from '@tallyui/database';
import type { RxCollection } from 'rxdb';
import {
  BehaviorSubject, concat, filter, firstValueFrom, map, merge, NEVER, of, switchMap, type Observable, type ObservableInput,
} from 'rxjs';
import {
  addPrinterProfileCollection, SCANNER_PROFILES_COLLECTION, scannerProfileCollection,
  type PrinterProfileCollection, type ScannerProfileCollection,
} from '@tallyui/pos';
import { appStorage, trackOpen } from '../app-storage';
import type { Session } from '../auth/session';
import { fetchCashierCapabilities, fetchPluginRights, type CashierCapabilities } from '../auth/capabilities';
import { watchPermissions, type PermissionsRefresh } from '../auth/permissions-refresh';
import { parkedCartSchema, parkedCartMigrationStrategies, type ParkedCartCollection } from '../sale/parked-carts';
import { receiptEmailSchema, receiptEmailMigrationStrategies, type ReceiptEmailCollection } from '../receipts/receipt-emails';
import { attachLogStore, openLogCollection, syncLogger, type LogCollection } from '../logs/log-store';
import { logPulledBatches } from '../logs/pull-log';
import { watchClock } from '../online/clock-skew';
import { fetchWithDeadline, StoreTimeoutError } from '../online/fetch-with-deadline';
import { openInTurn } from '../open-in-turn';
import { parkedCameBack, type MissingLists } from './missing-lists';
import { openList, openTwice, type Opened } from './open-list';
import { fetchStoreInfo } from './store-info';
import type { StoreInfo } from './store-info';
import { logCatalogueChecks } from '../logs/catalogue-check-log';

// Reconcile is the coupons' only source: start at once so a coupon made in WooCommerce reaches the till within 15 minutes.
const COUPON_RECONCILE_INTERVAL_MS = 15 * 60_000;

export interface Catalogue {
  db: TallyDatabase;
  coupons: RxCollection;
  // Undefined when the list could not be opened in this start; `missing` names it and its rows stay stored.
  parkedCarts?: ParkedCartCollection;
  receiptEmails?: ReceiptEmailCollection;
  missing: MissingLists;
  // How many parked sales are back after a start without their list; 0 when none are, or the cashier has confirmed it.
  parkedCameBack: number;
  logs: LogCollection;
  // Resolves once every log line so far is stored; a page that reloads at once loses the others.
  flushLogs(): Promise<void>;
  printerProfiles?: PrinterProfileCollection;
  // Scanners connected directly on this device (v2 device-local scanner_profiles); never replicated.
  scannerProfiles?: ScannerProfileCollection;
  connector: TallyConnector;
  store: StoreInfo;
  // The permissions as read at the start.
  cashier: CashierCapabilities;
  // Those of now: they start as `cashier` and follow the store while signed in.
  cashier$: Observable<CashierCapabilities>;
  // Reads them again by hand (Store health > Database).
  permissions: PermissionsRefresh;
  // Seconds the store's clock is ahead of this device's (negative: behind); undefined while they agree within a minute.
  clockSkew$: Observable<number | undefined>;
  capabilities?: ServerCapabilities;
  replication: TallyReplicationState<any>;
  // The coupons' replication; the Database page's Check for changes now resumes it.
  couponReplication: TallyReplicationState<any>;
  // Hourly request buckets of this device.
  requestMetrics: RequestMetrics;
  // The sync_cadence collection; D10c writes it.
  syncCadence?: SyncCadenceCollection;
  // The polling runner; D10c reads nextDueAtMs$.
  cadence: SyncCadenceRunner;
  // The products replication's notice; it follows the replication across clearAndSync.
  notice$: Observable<SyncNotice | undefined>;
  // False until the first products sync resolves, or with no product held until they are stored. A products or coupons
  // reset sets it false again until that collection's records are stored again; with both reset, until the later one is back.
  productsReady$: Observable<boolean>;
  // True once a products sync has ended without an error or a refused sign-in; false again only when they are cleared for a new download.
  productsDownloaded$: Observable<boolean>;
  // v2's Clear and Refresh: empties the collection, drops its checkpoint and check state, downloads it again.
  // Resolves once the records are stored again, rejects when the store refuses them, and stays pending when stop()
  // comes during the swap; does nothing after stop().
  clearAndSync(name: 'products' | 'coupons'): Promise<void>;
  setAccessToken(token: string): void;
  stop(): Promise<void>;
}

export function databaseName(session: Session): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < session.site.home.length; i++) {
    hash = Math.imul(hash ^ session.site.home.charCodeAt(i), 0x01000193);
  }
  return `tallywoo_${(hash >>> 0).toString(16)}_${session.tokens.user.id}`;
}

// onProgress gets the percent done as each step of the start ends; a failed start reports only the steps that ended.
interface StartOptions { storage?: unknown; fetchImpl?: typeof fetch; onProgress?: (percent: number) => void }

/** A start that fails after its database opened closes it again, so the next start of that name is not refused. */
export async function startCatalogue(session: Session, options: StartOptions = {}): Promise<Catalogue> {
  let close: (() => Promise<void>) | undefined;
  try {
    return await start(session, options, opened => { close = opened; });
  } catch (error) {
    await close?.().catch(() => {});
    throw error;
  }
}

/** Closes after the steps, also when one of them fails; that failure is then the one reported. */
function closeAfter(steps: () => Promise<void>, close: () => Promise<void>): Promise<void> {
  return steps().then(close, async error => { await close().catch(() => {}); throw error; });
}

async function start(session: Session, options: StartOptions, onOpen: (close: () => Promise<void>) => void): Promise<Catalogue> {
  const connector = createWooCommerceConnector();
  const requestMetrics = createRequestMetrics();
  // WCPOS sends the load as X-Server-Load (v2 engine-fetcher.ts:386).
  const metering = { serverLoadHeader: 'X-Server-Load' };
  const clock = watchClock();
  const context: SyncContext = {
    connectorId: connector.id,
    baseUrl: session.site.wcposApiUrl,
    headers: { ...connector.auth.getHeaders({ token: session.tokens.accessToken }) },
    // The arrow looks fetch up per request. No limit here: the downloads and the checks may take long.
    fetch: meteredFetch(clock.watch((input, init) => globalThis.fetch(input, init)), requestMetrics, metering),
  };
  const store = await fetchStoreInfo(session, context.headers, options.fetchImpl);
  options.onProgress?.(25);
  const [permissions, rights] = await Promise.all([
    fetchCashierCapabilities(session, context.headers, options.fetchImpl),
    fetchPluginRights(session, context.headers, options.fetchImpl),
  ]);
  const cashier: CashierCapabilities = { ...permissions, ...rights };
  const permissionsWatch = watchPermissions({
    cashier,
    read: () => fetchCashierCapabilities(session, context.headers, options.fetchImpl),
    readRights: () => fetchPluginRights(session, context.headers, options.fetchImpl),
  });
  context.fetch = permissionsWatch.watch(context.fetch!);
  let unanswered: StoreTimeoutError | undefined;
  const capabilities = await connector.capabilities?.({
    ...context,
    fetch: meteredFetch(async (input, init) => {
      try {
        return await fetchWithDeadline(input, init);
      } catch (error) {
        if (error instanceof StoreTimeoutError && !String(input).endsWith('/site')) unanswered = error;
        throw error;
      }
    }, requestMetrics, metering),
  });
  // The connector swallows it, and without the store's answer the till would offer payment tiles the store may have switched off.
  if (unanswered) throw unanswered;
  options.onProgress?.(50);
  const name = databaseName(session);
  const { db, close } = await openInTurn(name, () => createTallyDatabase({
    connector, name,
    // SQLite-wasm per ADR 0004; tests pass memory storage explicitly.
    storage: options.storage ?? appStorage(),
  }));
  onOpen(close);
  options.onProgress?.(75);
  // House rule: local-only collections, never replicated.
  // Each list on its own: one that cannot be upgraded must not keep the till shut.
  const failed: { list: string; name: string; error: string }[] = [];
  const opened = async <T>(list: string, name: string, opening: Promise<Opened<T>>) => {
    const { collection, error } = await opening;
    if (error !== undefined) failed.push({ list, name, error });
    return collection;
  };
  const parkedCarts = await opened('parked_carts', 'parked sales', openList<ParkedCartCollection>(db, 'parked_carts',
    { schema: parkedCartSchema, migrationStrategies: parkedCartMigrationStrategies }));
  const receiptEmails = await opened('receipt_emails', 'receipt emails', openList<ReceiptEmailCollection>(db, 'receipt_emails',
    { schema: receiptEmailSchema, migrationStrategies: receiptEmailMigrationStrategies }));
  const syncCadence = await opened(SYNC_CADENCE_COLLECTION, 'sync interval',
    openList<SyncCadenceCollection>(db, SYNC_CADENCE_COLLECTION, syncCadenceCollection()));
  const requestCounts = await opened(REQUEST_METRICS_COLLECTION, 'request counts',
    openList<RequestMetricsCollection>(db, REQUEST_METRICS_COLLECTION, requestMetricsCollection()));
  const { logs, emptied } = await openLogCollection(db);
  // With no product held the till has nothing to sell, and a refused sign-in ends the first sync on an empty page.
  const noProducts = !await db.products.findOne().exec();
  const metricsStore = requestCounts && persistRequestMetrics(requestMetrics, requestCounts);
  const cadenceProfile = syncCadence ? await readSyncCadence(syncCadence)
    : { preset: DEFAULT_SYNC_CADENCE_PRESET, ...SYNC_CADENCE_PRESETS[DEFAULT_SYNC_CADENCE_PRESET] };
  // Also local only (v2 device-local schema); the Print Dialog stays in memory, never stored.
  const printerProfiles = await opened('printer_profiles', 'printers', openTwice(db, () => addPrinterProfileCollection(db)));
  const scannerProfiles = await opened(SCANNER_PROFILES_COLLECTION, 'scanners',
    openList<ScannerProfileCollection>(db, SCANNER_PROFILES_COLLECTION, scannerProfileCollection()));
  const cameBack = await parkedCameBack(name, parkedCarts);
  options.onProgress?.(90);
  const logStore = attachLogStore(logs);
  if (emptied !== undefined) syncLogger.warn('The event log could not be upgraded. Rows that could not be upgraded were dropped.', { error: emptied });
  for (const { list, name, error } of failed) {
    syncLogger.warn(`The ${name} list could not be upgraded and was left as it is`, { list, error });
  }
  // RxDB fixes the page size at start, so a change on the Performance page applies from the next start.
  const { pullBatchSize } = cadenceProfile;
  const productOptions = { collection: db.products, adapter: connector.replication!.products!, context, pullBatchSize };
  const couponOptions = { collection: db.coupons, adapter: connector.replication!.coupons!, context, pullBatchSize };
  // A collection that was ever reset resumes under its generation's checkpoint.
  let replication = startReplication({ ...productOptions, generation: await replicationGeneration(db.products) });
  let couponReplication = startReplication({ ...couponOptions, generation: await replicationGeneration(db.coupons) });
  const startProductReconcile = () => startCatalogueReconcile({
    collection: db.products, adapter: connector.reconcile!.catalogue!, context,
    reSync: () => replication.reSync(), log: logCatalogueChecks('products'),
  });
  let reconcile = startProductReconcile();
  const startCouponReconcile = () => startCatalogueReconcile({
    collection: db.coupons, adapter: connector.reconcile!.coupons!, context,
    reSync: () => couponReplication.reSync(), stateId: 'coupons-reconcile',
    startDelayMs: 0, intervalMs: COUPON_RECONCILE_INTERVAL_MS, log: logCatalogueChecks('coupons'),
  });
  let couponReconcile = startCouponReconcile();
  // Products only, one check per tick, so the page's "~60 requests per hour" holds; coupons keep their
  // 15-minute reconcile. No connectivity tracker: the app passes none to startReplication either.
  // v2's apply.pull rows report each batch saved from the store.
  const pullLogs = [logPulledBatches(replication, 'products'), logPulledBatches(couponReplication, 'coupons')];
  // The arrows read the current replication, so the cadence follows clearAndSync.
  const cadence = startSyncCadence({
    targets: [{ reSync: () => replication.reSync(), isPaused: () => replication.isPaused() }],
    cadence$: syncCadence ? syncCadence$(syncCadence) : of(cadenceProfile),
  });
  const products$ = new BehaviorSubject(replication);
  const productsReady$ = new BehaviorSubject(false);
  const productsDownloaded$ = new BehaviorSubject(false);
  // The collections readiness waits for, each with the replication that ends the wait (undefined while it is swapped).
  const waiting = new Map<'products' | 'coupons', TallyReplicationState<any> | undefined>();
  const back = (name: 'products' | 'coupons') => { if (waiting.delete(name) && !waiting.size) productsReady$.next(true); };
  // A cancelled replication's initial sync never resolves, and a replaced one's is ignored. A failed wait ends it too:
  // waiting longer would not help.
  function watchReady(name: 'products' | 'coupons', state: TallyReplicationState<any>, synced: Promise<unknown>) {
    waiting.set(name, state);
    const end = () => { if (waiting.get(name) === state) back(name); };
    if (name === 'products') void downloaded(name, state).then(() => { if (!state.isStopped()) productsDownloaded$.next(true); }, () => {});
    void synced.then(end, end);
  }
  watchReady('products', replication, noProducts ? downloaded('products', replication) : replication.awaitInitialReplication());
  let stopped = false;
  const resets = new Map<string, Promise<void>>();
  // stop() waits for these, the swaps of a replication, but not for a re-download.
  const swaps = new Set<Promise<unknown>>();
  // The runner and pull log stop before the reset and start again on the replication that holds afterwards.
  function restart(name: 'products' | 'coupons') {
    if (name === 'products') reconcile = startProductReconcile();
    else couponReconcile = startCouponReconcile();
    pullLogs[name === 'products' ? 0 : 1] = logPulledBatches(name === 'products' ? replication : couponReplication, name);
  }
  // Resolves once a reset collection's records are stored. The initial replication alone ends too early: the coupons'
  // pull only drains what their check queues, and a refused sign-in ends it on an empty page.
  async function downloaded(name: 'products' | 'coupons', state: TallyReplicationState<any>) {
    const { state$ } = couponReconcile;
    // The till can sell without its coupons, so records the store refuses end each wait, the initial replication
    // included: the pull keeps retrying them. Products have nothing to sell, so they wait. After stop() nothing ends.
    const refused$ = name === 'products' ? NEVER : state.notice$.pipe(
      filter(notice => notice?.fixedBy === 'store'),
      map((notice): never => { throw Object.assign(new Error('The store refused the coupons'), { code: notice!.code }); }),
    );
    const until = <T>(wait: ObservableInput<T>) => firstValueFrom(merge(wait, refused$));
    await until(state.awaitInitialReplication());
    if (name === 'coupons') {
      // NEVER: a stopped check leaves this pending.
      const { lastResult, lastError } = await until(concat(state$, NEVER)
        .pipe(filter(check => check.lastResult !== undefined || errorKind(check.lastError) === 'store')));
      if (!lastResult) throw lastError;
    }
    const heldBySignIn = (notice?: SyncNotice) => notice?.fixedBy === 'till';
    do {
      await until(state.notice$.pipe(filter(notice => !heldBySignIn(notice))));
      await until(state.awaitInSync());
    } while (heldBySignIn(await firstValueFrom(state.notice$)));
  }
  // Makes the replication a reset left the current one. The wait is wrapped, so awaiting the swap does not await it.
  function swapTo(name: 'products' | 'coupons', state: TallyReplicationState<any>) {
    if (name === 'products') products$.next(replication = state);
    else couponReplication = state;
    restart(name);
    // The one place that keeps it pending after stop(), whichever wait it stood at: RxDB's cancel empties the pull on
    // its way, so awaitInSync() resolves with nothing stored.
    const synced = downloaded(name, state).finally(() => stopped ? new Promise<never>(() => {}) : undefined);
    watchReady(name, state, synced);
    return { synced };
  }
  async function reset(name: 'products' | 'coupons') {
    const products = name === 'products';
    waiting.set(name, undefined);
    productsReady$.next(false);
    (products ? reconcile : couponReconcile).stop();
    pullLogs[products ? 0 : 1].unsubscribe();
    const options = products ? productOptions : couponOptions;
    const old = products ? replication : couponReplication;
    // The reset cancels before it clears, so one that fails earlier leaves the signal alone.
    if (products) old.canceled$.subscribe(canceled => { if (canceled) productsDownloaded$.next(false); });
    let state: TallyReplicationState<any>;
    try {
      state = await resetCollection({
        ...options, state: old,
        reconcileStateIds: [products ? 'catalogue-reconcile' : 'coupons-reconcile'],
      });
    } catch (error) {
      // A failed reset keeps sync alive on whatever replication now holds, and nothing stays at syncing.
      if (!stopped && old.isStopped()) {
        // It failed after its cancel, so records may be gone: sync goes on, and readiness waits, on a new replication.
        const generation = await replicationGeneration(options.collection).catch(() => { throw error; });
        swapTo(name, startReplication({ ...options, generation }));
      } else if (!stopped) { restart(name); back(name); }
      throw error;
    }
    // Once cancelled its initial replication never ends, so the call stays pending.
    if (stopped) { await state.cancel(); return { synced: state.awaitInitialReplication() }; }
    return swapTo(name, state);
  }
  return {
    db, coupons: db.coupons, parkedCarts, receiptEmails, logs, flushLogs: () => logStore.flush(), printerProfiles, scannerProfiles, parkedCameBack: cameBack,
    missing: { parkedCarts: !parkedCarts, receiptEmails: !receiptEmails,
      settings: failed.filter(({ list }) => list !== 'parked_carts' && list !== 'receipt_emails').map(({ name }) => name) },
    connector, store, cashier, cashier$: permissionsWatch.cashier$, capabilities, requestMetrics, syncCadence, cadence,
    permissions: { reading$: permissionsWatch.reading$, refresh: permissionsWatch.refresh },
    clockSkew$: clock.skew$,
    get replication() { return replication; },
    get couponReplication() { return couponReplication; },
    notice$: products$.pipe(switchMap(state => state.notice$)),
    productsReady$,
    productsDownloaded$,
    clearAndSync(name) {
      if (stopped) return Promise.resolve();
      // A second call while one runs gets the same promise, not a second reset.
      const running = resets.get(name) ?? (async () => {
        const swap = reset(name);
        swaps.add(swap);
        const { synced } = await swap.finally(() => swaps.delete(swap));
        await synced;
      })().finally(() => resets.delete(name));
      resets.set(name, running);
      return running;
    },
    setAccessToken(token) {
      Object.assign(context.headers, connector.auth.getHeaders({ token }));
      void replication.resume();
      void couponReplication.resume();
      // The coupon check does not retry a refused sign-in, and a coupons reset waits for it.
      if (waiting.get('coupons')) couponReconcile.reconcile();
    },
    stop: trackOpen(() => closeAfter(async () => {
      stopped = true;
      permissionsWatch.stop();
      await Promise.allSettled(swaps);
      for (const pullLog of pullLogs) pullLog.unsubscribe();
      await logStore.detach();
      cadence.stop();
      reconcile.stop();
      couponReconcile.stop();
      await replication.cancel();
      await couponReplication.cancel();
      await metricsStore?.stop();
    }, close)),
  };
}
