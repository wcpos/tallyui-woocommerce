import { useEffect, useRef, useState, type JSX } from 'react';
import { View } from 'react-native';
import type { RxCollection } from 'rxdb';
import { catchError, debounceTime, from, of, startWith, switchMap } from 'rxjs';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, IconButton, Text,
} from '@tallyui/components';
import { countFresh } from '@tallyui/pos';
import { estimateCollectionSize, formatBytes } from '../lib/health/database-stats';
import { useManualSync } from '../lib/health/use-manual-sync';
import { useOnlineStatus } from '../lib/online/online-status';
import { toast } from '../lib/toast/toast';
import { MoreIcon, TrashIcon } from './icons';

export interface DatabaseCountRow {
  key: string;
  label: string;
  /** Undefined when this start could not open the list. */
  collection: RxCollection<any> | undefined;
  onSyncNow?(): Promise<void>;
  onClear?(): Promise<void>;
}

// v2's column head (components/src/table/index.tsx:105-109, TABLE_HEAD_TEXT = text/ladder.ts:18 `caption`): muted,
// text-xs, tracking-wide, uppercase, at its ui weight (global.css `--type-w-ui: 500`).
const HEAD = 'text-xs font-medium uppercase tracking-wide text-muted-foreground';
// v2's DB_ROW (health/database.tsx:264, `items-center gap-3 py-2`) on TableRow (table/index.tsx:92, `min-h-row
// border-b border-border`): py-2 round the row's 44 px ⋮ (w-ctl) under the 1 px rule is the demo's 61 px row.
const ROW = 'min-h-[61px] justify-center gap-1 border-b border-border py-2';
// v2's on-device column (health/database.tsx:267, DB_COLUMN.local `w-20 flex-none items-end`).
const LOCAL = 'w-20 text-right';
// v2's size column (database.tsx:270).
const SIZE = 'w-20 text-right';
// v2 use-collection-sizes.ts:11.
const SIZE_DEBOUNCE_MS = 2_000;
// v2's actions column (health/database.tsx:271, DB_COLUMN.actions `w-ctl flex-none`): the ⋮'s own 44 px, kept on
// every row and the head so the counts line up whether or not a row has a menu.
const ACTIONS = 'w-11';

export function DatabaseCounts({ rows, onCount }: {
  rows: DatabaseCountRow[]; onCount?(key: string, count: number): void;
}): JSX.Element {
  // v2 draws a flat Table, no inner box (health/database.tsx:719); its header row is a TableRow of h-9 heads
  // (database.tsx:720-739; table/index.tsx:92 min-h-row 44 px, :112 h-9). On server and Coverage wait on the connector.
  return (
    <View testID="db-table">
      <View testID="db-table-head" className="min-h-11 flex-row items-center gap-3 border-b border-border">
        <Text testID="db-head-collection" className={`flex-1 ${HEAD}`}>Collection</Text>
        <Text testID="db-head-local" className={`${LOCAL} ${HEAD}`}>On device</Text>
        <Text testID="db-head-size" className={`${SIZE} ${HEAD}`}>Size</Text>
        <View className={ACTIONS} />
      </View>
      {rows.map(row => row.collection ? <CountRow key={row.key} row={{ ...row, collection: row.collection }} onCount={onCount} />
        : <View key={row.key} testID={`db-row-${row.key}`} className={`${ROW} flex-row items-center justify-between`}>
          <Text className="font-medium">{row.label}</Text>
          <Text testID={`db-row-count-${row.key}`} className="text-muted-foreground">Could not be opened</Text>
        </View>)}
    </View>
  );
}

function CountRow({ row, onCount }: { row: DatabaseCountRow & { collection: RxCollection<any> }; onCount?(key: string, count: number): void }): JSX.Element {
  const [count, setCount] = useState<number | null>(null);
  const [size, setSize] = useState<number | null>(null);
  const { syncing, sync } = useManualSync(() => row.onSyncNow!());
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const reachable = useOnlineStatus().status === 'online-website-available';
  // Read through a ref so a new callback never resubscribes: one count subscription per collection
  const report = useRef({ key: row.key, onCount });
  report.current = { key: row.key, onCount };
  useEffect(() => {
    // countFresh, not count().$: RxDB refuses a slow count on SQLite storage
    const subscription = row.collection.eventBulks$.pipe(startWith(null),
      switchMap(() => countFresh(row.collection, {}))).subscribe(next => {
      setCount(next);
      report.current.onCount?.(report.current.key, next);
    });
    return () => subscription.unsubscribe();
  }, [row.collection]);
  useEffect(() => {
    const subscription = row.collection.eventBulks$.pipe(startWith(null), debounceTime(SIZE_DEBOUNCE_MS),
      switchMap(() => from(estimateCollectionSize(row.collection)).pipe(catchError(() => of(null)))))
      .subscribe(next => setSize(next));
    return () => subscription.unsubscribe();
  }, [row.collection]);

  async function clear() {
    setConfirm(false);
    if (clearing || !row.onClear) return;
    const error = { type: 'error', title: `Couldn’t finish re-downloading ${row.label}`,
      description: 'Check your connection and try again. If it keeps failing, reload the app.' } as const;
    if (!reachable) return void toast(error);
    setClearing(true);
    try {
      await row.onClear();
      toast({ type: 'success', title: `${row.label} re-downloaded fresh from your server` });
    } catch { toast(error); }
    finally { setClearing(false); }
  }

  const sizeText = formatBytes(size);
  const sizeLabel = sizeText !== null ? `≈ ${sizeText}` : '—';
  const countLabel = (count ?? 0).toLocaleString();
  return (
    <View testID={`db-row-${row.key}`} className={ROW}>
      <View className="flex-row items-center gap-3">
        {/* v2's collection label in font-medium, the count right-aligned in tabular figures (database.tsx:391, :413) */}
        <View className="flex-1">
          <Text className="font-medium">{row.label}</Text>
          {clearing && <Text testID={`db-row-clearing-${row.key}`} className="text-xs text-muted-foreground">
            Re-downloading — {countLabel} so far
          </Text>}
        </View>
        <Text testID={`db-row-count-${row.key}`} className={`${LOCAL} tabular-nums`}>{count === null ? '…' : String(count)}</Text>
        {/* v2 database.tsx:415-419, the key rank (text/ladder.ts:14). */}
        <Text testID={`db-row-size-${row.key}`} className={`${SIZE} tabular-nums text-sm text-muted-foreground`}>
          {sizeLabel}
        </Text>
        <View className={ACTIONS}>
          {/* v2's row menu (health/database.tsx:347-374): a ⋮ IconButton (`more`, size-ctl 44 px, 18 px muted glyph,
              "More actions"), disabled while busy, its content aligned to the end. Products and Coupons can clear and re-download. */}
          {(row.onSyncNow || row.onClear) && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton testID={`db-row-menu-${row.key}`} accessibilityLabel="More actions" className="h-11 w-11"
                disabled={syncing || clearing}><MoreIcon size={18} strokeWidth={1.5} className="text-muted-foreground" /></IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {row.onSyncNow && <DropdownMenuItem testID={`db-row-sync-now-${row.key}`} onPress={() => void sync()}>
                <Text>Check for changes now</Text>
              </DropdownMenuItem>}
              {row.onSyncNow && row.onClear && <DropdownMenuSeparator />}
              {/* TallyUI's DropdownMenuItem has no destructive variant (v2 `variant="destructive"`), so colour the icon and text. */}
              {row.onClear && <DropdownMenuItem testID={`db-row-clear-${row.key}`} className="gap-2" onPress={() => setConfirm(true)}>
                <TrashIcon size={18} strokeWidth={1.5} className="text-destructive" />
                <Text className="text-destructive">Clear &amp; re-download…</Text></DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </View>
      </View>
      {confirm && <AlertDialog open onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear {row.label} from this device?</AlertDialogTitle>
            <AlertDialogDescription testID={`db-row-clear-body-${row.key}`}>
              {countLabel} {row.label.toLowerCase()} ({sizeLabel}) will be removed and re-downloaded fresh from your server.
              Sales and orders are not affected. You can keep selling — search may be incomplete for a minute.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild onPress={() => setConfirm(false)}>
              <Button variant="outline" testID={`db-row-clear-cancel-${row.key}`}><Text>Cancel</Text></Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild onPress={clear}>
              <Button variant="destructive" testID={`db-row-clear-confirm-${row.key}`}><Text>Clear &amp; re-download</Text></Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </View>
  );
}
