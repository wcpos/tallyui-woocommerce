import type { WooSiteInfo } from '@tallyui/connector-woocommerce';
import { hasActor, presetFilters, summarizeOutboxHealth, type LogLevel, type OutboxState } from '@tallyui/pos';
import type { OnlineStatus } from '../online/online-status';
import { SOFTWARE_NAME, SOFTWARE_VERSION } from '../software';
import type { LogRecord } from './log-store';

export type LogPreset = 'all' | 'actions' | 'errors' | 'sync';
// The TallyUI outboxes that send to the store, plus the store pulls.
export const SYNC_SCOPES = ['outbox', 'register-commands', 'sync'];
// v2 readRecentErrorLogs keeps 10.
export const RECENT_ERRORS_LIMIT = 10;
// v2 buildDebugInfo lists the first 10 stuck records under their full count.
export const DEBUG_STUCK_RECORDS_LIMIT = 10;

export type LevelKind = LogLevel | 'action' | 'sync';
// v2 displayKind (logs/logs-logic.ts:64-80), derived, never stored: severity wins, then an actor reads as an action,
// then debug (it outranks the domain, so verbose rows stand out of the feed), then the sync domain, else the level.
export function displayKind(row: LogRecord): LevelKind {
  if (row.level === 'error' || row.level === 'warn') return row.level;
  if (hasActor(row)) return 'action';
  if (row.level === 'debug') return 'debug';
  return SYNC_SCOPES.includes(row.scope) ? 'sync' : row.level;
}

// v2 presetFilters: debug rows show under All, Actions and Sync only while verbose diagnostics is on; Errors stays
// error-only. Actions keeps only what a person did: rows whose actor names an id or a name. The preset is a domain
// filter and the kind a display-kind filter (logs-logic.ts:94-102): they compose, so Sync + verbose keeps debug sync
// rows that the sync kind leaves out.
export function matchesLogFilter(row: LogRecord, preset: LogPreset, kind?: LevelKind, verbose = false): boolean {
  if (kind !== undefined && displayKind(row) !== kind) return false;
  if (preset === 'actions') return presetFilters('actions', verbose).level.includes(row.level) && hasActor(row);
  return (verbose || row.level !== 'debug')
    && (preset === 'all' || (preset === 'errors' ? row.level === 'error' : SYNC_SCOPES.includes(row.scope)));
}

export function formatDurationMs(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}s`;
}

export function buildLogEntryReport(row: LogRecord): string {
  const name = row.actor?.name?.trim();
  const qualifiers = [row.actor?.role?.trim(), row.actor?.id && `id ${row.actor.id}`].filter(Boolean).join(', ');
  const actor = name ? `${name}${qualifiers ? ` (${qualifiers})` : ''}` : qualifiers;
  const duration = formatDurationMs(row.durationMs);
  let detail = row.detail;
  try { if (detail) detail = JSON.stringify(JSON.parse(detail), null, 2); } catch { /* Keep non-JSON details as stored. */ }
  return [`${SOFTWARE_NAME} log entry — ${new Date(row.timestamp).toISOString()}`,
    row.level && `Level: ${row.level}`, row.code && `Error code: ${row.code}`, row.scope && `Category: ${row.scope}`,
    actor && `Actor: ${actor}`, row.outcome && `Outcome: ${row.outcome}`, row.message && `Message: ${row.message}`,
    duration && `Request: ${duration}`, row.syncRecord && `Record: ${row.syncRecord.collection} ${row.syncRecord.recordId} · ${row.syncRecord.outcome}`,
    row.syncRecord?.reason && `Reason: ${row.syncRecord.reason}`,
    (row.count ?? 1) > 1 && `Attempts: ${row.count} (${new Date(row.timestamp).toISOString()} → ${new Date(row.lastSeen ?? row.timestamp).toISOString()})`,
    row.id && `Log id: ${row.id}`, detail && `Details:\n${detail}`,
  ].filter(Boolean).join('\n');
}

const DRAWER_FIGURES = ['amount', 'counted', 'variance', 'threshold'];
/** The row without the drawer figures of a register entry, for a cashier who counts blind. The stored row keeps them. */
export function withoutDrawerFigures(row: LogRecord): LogRecord {
  if (!row.detail) return row;
  let data: any;
  try { data = JSON.parse(row.detail); } catch {
    // A detail cut at LOG_DETAIL_MAX_CHARS could still hold a figure.
    if (!row.detail.includes('"type":"register.')) return row;
    const { detail: _cut, ...rest } = row;
    return rest;
  }
  const context = data?.context;
  if (typeof context?.type !== 'string' || !context.type.startsWith('register.')) return row;
  const kept = Object.fromEntries(Object.entries(context).filter(([key]) => !DRAWER_FIGURES.includes(key)));
  return { ...row, detail: JSON.stringify({ ...data, context: kept }) };
}

export function startOfLocalDay(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function formatLogTime(timestamp: number, now: number): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return timestamp >= startOfLocalDay(now) ? time
    : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

/** Count rows once, even with repeats. Events use the first occurrence and errors use the latest. */
export function logStats(rows: LogRecord[], now: number): { eventsToday: number; errorsToday: number } {
  const start = startOfLocalDay(now);
  const eventsToday = rows.filter(row => row.level !== 'debug' && row.timestamp >= start).length;
  const errorsToday = rows.filter(row => row.level === 'error' && (row.lastSeen ?? row.timestamp) >= start).length;
  return { eventsToday, errorsToday };
}

export const IDLE_OUTBOX_STATE: OutboxState = { pending: 0, sending: false };
export interface OutboxSyncStats {
  waiting: number; stuck: number; rejected: number;
  failing: { commandId: string; since: number; reason: string }[];
  /** Set while every waiting sale waits for the store's settings; `stuck` then counts them all. */
  storeWaits?: true;
}

/** Whether sales wait because the store does not answer. Offline that is no alarm: they go out once the till is online. */
export function waitsForStore(outbox: { enabled: boolean; storeUnread?: boolean; offline?: boolean }): boolean {
  return !!outbox.storeUnread && !outbox.offline;
}

// Stuck records and changes waiting to send come from the outboxes' own state, not from log rows. Tally sends no
// register_commands yet (useRegisterSession gets no `commands`); when it does, the register outbox's state goes in
// as the second argument. `storeWaits` is waitsForStore's answer.
export function outboxSyncStats(sales: OutboxState, tillUpdates: OutboxState = IDLE_OUTBOX_STATE, storeWaits = false): OutboxSyncStats {
  const health = summarizeOutboxHealth(sales, tillUpdates);
  const failing = [sales, tillUpdates].flatMap(state => state.stuck?.orders ?? [])
    .map(({ commandId, since, reason }) => ({ commandId, since, reason })).sort((a, b) => a.since - b.since);
  const waiting = health.sales.pending + health.tillUpdates.pending;
  const rejected = health.sales.rejected + health.tillUpdates.rejected;
  // A failing sale waits too, so it is counted once.
  return storeWaits && waiting > 0 ? { waiting, stuck: waiting + rejected, rejected, failing, storeWaits }
    : { waiting, stuck: health.attention, rejected, failing };
}

// v2 takes the stuck records as their own input, so the copy shows the same counts as the stats.
// A version the store did not give reads unknown; only a store with WCPOS Pro has a Pro line (logs-logic.ts:426-485).
export function buildDebugInfo({ now, platform, storeName, siteUrl, connectivity, rows, verbose, sync, siteInfo, lastCheck }: {
  platform: string; connectivity: OnlineStatus;
  now: number; storeName: string; siteUrl: string; rows: LogRecord[]; verbose: boolean; sync: OutboxSyncStats;
  siteInfo?: WooSiteInfo; lastCheck?: { atMs: number } | null;
}): string {
  const { eventsToday, errorsToday } = logStats(rows, now);
  const errors = rows.filter(row => row.level === 'error')
    .sort((a, b) => (b.lastSeen ?? b.timestamp) - (a.lastSeen ?? a.timestamp))
    .slice(0, RECENT_ERRORS_LIMIT);
  const stuckLines = [
    ...(sync.storeWaits ? [`  - ${sync.waiting} waiting: the store's settings could not be read`] : []),
    ...sync.failing.slice(0, DEBUG_STUCK_RECORDS_LIMIT).map(order => `  - ${new Date(order.since).toISOString()} | failing`
      + ` | ${order.commandId} | ${order.reason}`),
    ...(sync.rejected > 0 ? [`  - ${sync.rejected} refused by the store: see Store health`] : []),
  ];
  return [
    `${SOFTWARE_NAME} debug info — ${new Date(now).toISOString()}`,
    `App version: ${SOFTWARE_VERSION}`, `Platform: ${platform}`,
    `WordPress: ${siteInfo?.wordpress ?? 'unknown'}`, `WooCommerce: ${siteInfo?.woocommerce ?? 'unknown'}`,
    `WCPOS: ${siteInfo?.wcpos ?? 'unknown'}`, ...(siteInfo?.wcposPro ? [`WCPOS Pro: ${siteInfo.wcposPro}`] : []),
    `Store: ${storeName}`, `Site: ${siteUrl}`,
    `Connectivity: ${connectivity}`,
    // Unlike v2's lane, the cadence only starts a check and never hears the store's answer, so no "(ok)" here.
    `Last sync tick: ${lastCheck ? new Date(lastCheck.atMs).toISOString() : 'none yet'}`,
    `Events today: ${eventsToday}`, `Errors today: ${errorsToday}`, `Stuck records: ${sync.stuck}`,
    `Changes waiting to send: ${sync.waiting}`, `Verbose diagnostics: ${verbose ? 'on' : 'off'}`,
    '', `Recent errors (${errors.length}):`,
    ...(errors.length ? errors.map(row => `  - ${new Date(row.timestamp).toISOString()} | ${row.code ?? '-'} | ${row.scope} | ${row.message}`
      + ((row.count ?? 1) > 1 ? ` (×${row.count}, last ${new Date(row.lastSeen ?? row.timestamp).toISOString()})` : '')) : ['  none']),
    '', `Stuck records (${sync.stuck}):`, ...(stuckLines.length ? stuckLines : ['  none']),
  ].join('\n');
}
