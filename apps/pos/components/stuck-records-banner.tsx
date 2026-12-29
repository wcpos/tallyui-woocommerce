import { useEffect, useReducer, useState, type JSX } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Text, orderReference } from '@tallyui/components';
import type { OutboxState } from '@tallyui/pos';
import { IDLE_OUTBOX_STATE, outboxSyncStats, waitsForStore } from '../lib/logs/log-view';
import { storeStuckText, useOutbox } from '../lib/sale/outbox-context';

const STORE_ERROR_TAIL = 'If this stays, open Plugins in WordPress and check that WCPOS is active and up to date. '
  + 'If a security plugin runs there, let it allow addresses that contain /wcpos/v2/.';

// Plain words for the two codes a cashier meets while the store fails; Logs and the debug info keep the code.
// Once the store refuses the whole batch the outbox plans no retry, so the cashier has to press Retry.
function uploadProblem(reason: string, { sending, nextAttemptAt }: OutboxState): string {
  const next = sending || nextAttemptAt !== undefined ? 'The till tries again by itself.' : 'Press Retry to try the waiting sales again.';
  const status = /^status_(5\d\d)$/.exec(reason)?.[1];
  if (status) return `the store answered with an error (${status}). ${next} ${STORE_ERROR_TAIL}`;
  return reason === 'store_status_unknown' ? `the till could not read the store's status. ${next} ${STORE_ERROR_TAIL}` : reason;
}

// The sending or retrying line of the library's SyncStatus, in its words, for the next read of the store.
// The clock is read at every draw and never kept: it can be corrected, or a read can be slow, between two pauses.
function NextRead({ state: { sending, nextAttemptAt } }: { state: OutboxState }): JSX.Element {
  const [, draw] = useReducer((draws: number) => draws + 1, 0);
  useEffect(() => {
    if (sending) return;
    const timer = setInterval(draw, 1000);
    return () => clearInterval(timer);
  }, [sending, nextAttemptAt]);
  const now = Date.now();
  const seconds = Math.max(0, Math.ceil(((nextAttemptAt ?? now) - now) / 1000));
  return <Text testID="db-attention-next" className="text-xs text-muted-foreground">
    {sending ? 'Sending…' : `Retrying in ${seconds} s.`}</Text>;
}

/**
 * v2's Database attention panel (packages/core/src/screens/main/health/attention-panel.tsx): the stuck count, the oldest
 * failing sale's server reason, Retry (the outbox's flush, which re-attempts the pending queue) and View log. No Fix
 * record: Tally has no edit surface for a stuck sale. Drawn as rejected-orders-panel.tsx draws its callout, the
 * title in the destructive tone (TallyUI has no notice component).
 */
export function StuckRecordsBanner(): JSX.Element | null {
  const router = useRouter();
  const outbox = useOutbox();
  const sync = outboxSyncStats(outbox.enabled ? outbox.state : IDLE_OUTBOX_STATE, undefined, waitsForStore(outbox));
  const unread = outbox.enabled && sync.storeWaits;
  const first = unread ? undefined : sync.failing[0];
  const orders = outbox.enabled ? outbox.orders : null;
  const [name, setName] = useState<string>();
  useEffect(() => {
    setName(undefined);
    if (!orders || !first) return;
    const subscription = orders.findOne({ selector: { commandId: first.commandId } }).$
      .subscribe(order => setName(order ? orderReference(order) : undefined));
    return () => subscription.unsubscribe();
  }, [orders, first?.commandId]);
  const n = sync.stuck;
  if (n === 0) return null;
  return (
    <View testID="db-attention-panel" className="gap-3 rounded-lg border border-border p-4">
      <View className="gap-1">
        <Text testID="db-attention-title" className="font-semibold text-destructive">
          {`${n} ${n === 1 ? 'record needs' : 'records need'} attention`}</Text>
        {/* Never the raw command id: support reads that from the log. */}
        {unread && <Text testID="db-attention-reason">{outbox.storeStuck ? storeStuckText('its sales')
          : "This till could not read the store's settings, so its sales wait here."}</Text>}
        {unread && <NextRead state={outbox.state} />}
        {outbox.enabled && first && <Text testID="db-attention-reason">{`"${name ?? 'A sale'}" can't upload — ${uploadProblem(first.reason, outbox.state)}`}</Text>}
      </View>
      <View className="flex-row items-center gap-1">
        {/* A refused sale is sent again from the refused panel below. */}
        {outbox.enabled && (unread || first) && <Button size="sm" testID="db-attention-retry" onPress={() => { void outbox.flush(); }}>
          <Text>Retry</Text></Button>}
        <Button variant="ghost" size="sm" testID="db-attention-view-log" onPress={() => router.push('/health/logs')}>
          <Text>View log ›</Text></Button>
      </View>
    </View>
  );
}
