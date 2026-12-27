import { useState } from 'react';
import type { ReactNode } from 'react';
import { View, type ViewProps } from 'react-native';
import { Path } from 'react-native-svg';
import { createSvgIcon, DropdownMenuItem, IconButton, Separator, Text, Tooltip, TooltipContent, TooltipTrigger } from '@tallyui/components';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { useIsWide } from '../lib/layout/wide';
import { toast } from '../lib/toast/toast';
import { LongPressMenu } from './catalogue-filter-chips';

// v2's surface (WCPOS monorepo packages/core/src/screens/main/components/data-table/surface.tsx), inset by v2's page
// gutter in a window (packages/components/src/lib/ground.ts:46-58, `mx-gutter`, 3 units, 12 px), the same gutter as
// the area bar and rows above it (useAreaGutter, area-header.tsx).
// v2's phone is `useIsPhone` (packages/components/src/lib/device.ts: width < 768 or height < 480), which is
// `!useIsWide()` here.

/** The card every area table sits on: inset and rounded in a window, edge to edge under a hairline on a phone. */
export function TableSurface({ className, ...props }: ViewProps & { className?: string }) {
  const phone = !useIsWide();
  const shape = phone ? 'mb-2 border-t' : 'mx-3 mb-2 overflow-hidden rounded-lg border';
  return <View className={['min-h-0 flex-1 border-border bg-card', shape, className].filter(Boolean).join(' ')} {...props} />;
}

/** The count row under the card: the card's gutter, then the cell's own 12, so its text lines up with the cells'. */
export function CaptionRowInset({ children }: { children: ReactNode }) {
  const phone = !useIsWide();
  return (
    <View testID="data-table-caption-inset" className={phone ? 'px-1 pb-4' : 'px-3 pb-4'}>
      <View className="px-3">{children}</View>
    </View>
  );
}

// lucide `refresh-cw`, v2's `refresh` icon, as the catalogue's Sync button draws it.
const SyncIcon = createSvgIcon('SyncIcon', () => <><Path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><Path d="M21 3v5h-5" />
  <Path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><Path d="M8 16H3v5" /></>);
// lucide `trash-2`, v2's `delete` icon, on the Sync menu's Clear and Refresh row.
const DeleteIcon = createSvgIcon('DeleteIcon', () => <><Path d="M10 11v6" /><Path d="M14 11v6" /><Path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
  <Path d="M3 6h18" /><Path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>);

/** v2's SyncButton (screens/main/components/sync-button.tsx:23-55): never disabled for activity; the glyph turns while `active`.
 *  With `onClearAndSync`, a long press opens Sync and Clear and Refresh (v2 asks no confirmation). */
export function SyncButton({ active, onSync, onClearAndSync, testID = 'data-table-sync', size = 14, className }: {
  active: boolean; onSync?(): void; onClearAndSync?(): void; testID?: string; size?: number; className?: string;
}) {
  const label = onClearAndSync ? 'Press to sync, long press for more options' : 'Sync';
  const button = (onLongPress?: () => void) => (
    <>
      {/* v2 sync-button.tsx:39-53 never disables it: the turning glyph is the motion, at full strength. A press while
          it turns does nothing, so one re-sync runs at a time. */}
      {/* v2 sync-button.tsx:33-58 wraps the button in a Tooltip that reads common.sync, "Sync". */}
      <Tooltip><TooltipTrigger asChild>
        <IconButton testID={testID} accessibilityLabel={label} variant="ghost" size="sm" className={className} disabled={!onSync} onPress={active ? undefined : onSync}
          onLongPress={onLongPress}>
          <View testID={active ? `${testID}-active` : undefined} className={active ? 'animate-spin' : undefined}><SyncIcon size={size} /></View>
        </IconButton>
      </TooltipTrigger><TooltipContent><Text>{label}</Text></TooltipContent></Tooltip>
    </>
  );
  if (!onClearAndSync) return button();
  return <LongPressMenu chip={button}>
    <DropdownMenuItem testID={`${testID}-menu-sync`} className="gap-2" onPress={active ? undefined : onSync}>
      <SyncIcon size={18} className="text-foreground" /><Text>Sync</Text></DropdownMenuItem>
    <Separator />
    <DropdownMenuItem testID={`${testID}-menu-clear`} className="gap-2" onPress={onClearAndSync}>
      <DeleteIcon size={18} className="text-destructive" /><Text className="text-destructive">Clear and Refresh</Text></DropdownMenuItem>
  </LongPressMenu>;
}

/** v2's DataTableFooter (components/data-table/footer.tsx) and SyncButton (components/sync-button.tsx): "Showing N of M"
 *  when something vouches for the total, else "Showing N", then the sync button, which turns while `active`. */
export function TableCount({ shown, total, active, onSync, onClearAndSync }: {
  shown: number; total: number | null; active: boolean; onSync?(): void; onClearAndSync?(): void;
}) {
  const count = total === null ? `Showing ${shown.toLocaleString()}` : `Showing ${shown.toLocaleString()} of ${total.toLocaleString()}`;
  return (
    <View testID="data-table-caption-row" className="flex-row items-center justify-end gap-1">
      <Text testID="data-table-count" className="text-sm text-muted-foreground">{count}</Text>
      <SyncButton active={active} onSync={onSync} onClearAndSync={onClearAndSync} />
    </View>
  );
}

/** A replicated collection's sync state (Products, Coupons): the catalogue's start, or a re-sync or reset asked here. */
export function useCatalogueSync(name: 'products' | 'coupons'): { active: boolean; sync?(): void; clearAndSync?(): void } {
  const { catalogue, status } = useCatalogue();
  const [pending, setPending] = useState(false);
  const active = pending || status === 'starting' || status === 'syncing';
  if (!catalogue) return { active };
  const replication = name === 'products' ? catalogue.replication : catalogue.couponReplication;
  return { active, sync() {
    setPending(true);
    replication.reSync();
    void replication.awaitInSync().catch(() => {}).finally(() => setPending(false));
  }, clearAndSync() {
    setPending(true);
    void catalogue.clearAndSync(name).catch(() => { toast({ type: 'error', title: 'Clear and Refresh failed' }); })
      .finally(() => setPending(false));
  } };
}
