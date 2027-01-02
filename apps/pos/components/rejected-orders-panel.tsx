import { useRef, useState, type JSX } from 'react';
import { View } from 'react-native';
import type { RxCollection } from 'rxdb';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  IconButton, orderReference, Text,
} from '@tallyui/components';
import { isRequeueableOrder, readFresh, type PosOrder } from '@tallyui/pos';
import { plainMoney, useFormatStoreMoney } from '../lib/money/store-money';
import { isDiscardableOrder, refusedReason, useRefusedOrdersRead } from '../lib/orders/use-refused-orders';
import { isReopenableOrder, type ReopenAnswer, type ReopenRefused } from '../lib/orders/use-reopen-refused';
import { toast } from '../lib/toast/toast';
import { MoreIcon, TrashIcon } from './icons';
import { queuedAgo } from './queued-emails-panel';

// v2 core.json:2640 resolution_failed_hint, "reload WCPOS" as "reload the app" (the app never names itself to a cashier).
const REQUEUE_FAILED = { type: 'error', title: 'Couldn’t queue that again.', description: 'Try again. If it keeps failing, reload the app.' } as const;
const DISCARD_FAILED = { type: 'error', title: 'Couldn’t discard that change.', description: 'Try again. If it keeps failing, reload the app.' } as const;

// v2 health.database.already_resolved: somebody else settled the change first.
const ALREADY_RESOLVED = { type: 'info', title: 'Already resolved — nothing more to do.' } as const;

/** What a row holds of its last Reopen press. `text` is gone while the next press runs. */
type RowAnswer = Partial<Omit<Extract<ReopenAnswer, { reopened: false }>, 'reopened'>>;

export function RejectedOrdersPanel({ orders, onRequeue, onReopen, onDiscard, storageRefuses, now = () => new Date() }: {
  orders: RxCollection<PosOrder> | null;
  onRequeue(orderIds: string[]): Promise<number>;
  /** Brings a refused sale back on the till (`useReopenRefused`); absent, no row offers it. */
  onReopen?: ReopenRefused;
  /** Deletes a refused sale from the device (the outbox's `discard`); absent, no row offers it. */
  onDiscard?(orderId: string): Promise<boolean>;
  /** True, with a toast, while the local database is stopped (`useStorageStop`). */
  storageRefuses?: () => boolean;
  now?: () => Date;
}): JSX.Element | null {
  const { rows, readError, standsFor } = useRefusedOrdersRead(orders);
  const fmt = useFormatStoreMoney();
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, RowAnswer>>({});

  async function requeue(id: string) {
    if (guard.current || storageRefuses?.()) return;
    guard.current = true;
    setBusy(true);
    try {
      const count = await onRequeue([id]);
      // v2 rejected-mutations.tsx:99-148: the result is a toast; a count of 0 is a failure.
      toast(count > 0 ? { type: 'success', title: 'Queued to send again.' } : REQUEUE_FAILED);
    } catch { toast(REQUEUE_FAILED); }
    finally { guard.current = false; setBusy(false); }
  }
  async function reopen(order: PosOrder, withoutCoupon?: true) {
    if (!onReopen || guard.current || storageRefuses?.()) return;
    guard.current = true;
    setBusy(true);
    // The press without the coupon comes after a final answer, so its button and that answer's end stand until the new one.
    const before: RowAnswer = withoutCoupon ? { ...answers[order.id], text: undefined } : {};
    const keep = (answer: RowAnswer) => setAnswers(now => ({ ...now, [order.id]: answer }));
    keep(before);
    try {
      const answer = await onReopen(order, withoutCoupon);
      // A reopened sale leaves the list by itself. Lost and listed again, it starts fresh.
      if (answer.reopened) setAnswers(({ [order.id]: _forgotten, ...others }) => others);
      else keep({ text: answer.text, final: answer.final || before.final,
        withoutCoupon: answer.withoutCoupon ?? (answer.final ? undefined : before.withoutCoupon) });
    } finally { guard.current = false; setBusy(false); }
  }
  /** After a discard that deleted nothing: false when there is nothing left to discard. A failed read throws. */
  const stillRefused = async (id: string) => !orders
    || (await readFresh(orders, { selector: { id } }))[0]?.syncStatus === 'rejected';
  async function discard(id: string) {
    setAsked(null);
    if (!onDiscard || guard.current || storageRefuses?.()) return;
    guard.current = true;
    setBusy(true);
    try {
      toast(await onDiscard(id) ? { type: 'success', title: 'Deleted from this device.' }
        : await stillRefused(id) ? DISCARD_FAILED : ALREADY_RESOLVED);
    } catch { toast(DISCARD_FAILED); }
    finally { guard.current = false; setBusy(false); }
  }
  // Deleting an order that replaced an earlier refused one would bring that earlier one back to the list.
  const canDiscard = (order: PosOrder) => onDiscard !== undefined && isDiscardableOrder(order) && !standsFor?.has(order.id);
  // Forgotten once its sale changed, so the question never comes back by itself.
  if (asked !== null && !rows.some(order => order.id === asked && canDiscard(order))) setAsked(null);
  // v2 rejected-mutations.tsx:70-82: a failed read is a bad-tone Notice (TallyUI has none: session-hold-banner's band), never "none refused".
  if (readError) return (
    <View testID="db-rejected-read-error" className="gap-1 rounded-lg border border-destructive/45 bg-destructive/10 px-3 py-2.5">
      <Text className="font-medium text-foreground">Couldn't read recovery data</Text>
      <Text className="text-muted-foreground">This panel could not check for refused changes, so it may be missing sales that only exist on this device. Reload this screen to try again.</Text>
    </View>
  );
  if (!rows.length) return null;
  const n = rows.length;
  const money = (amount: number, currency: string) => fmt({ amount, currency }) ?? plainMoney({ amount, currency });
  const canReopen = (order: PosOrder) => onReopen !== undefined && isReopenableOrder(order);
  const reopens = rows.some(canReopen);
  const sendsAgain = !reopens || rows.some(isRequeueableOrder);
  return (
    <View testID="db-rejected" className="gap-3 rounded-lg border border-border p-4">
      <View testID="db-rejected-callout" className="gap-1">
        <Text className="font-semibold">{`${n} ${n === 1 ? 'change' : 'changes'} never reached your server`}</Text>
        <Text>{'Your server refused these and nothing will retry them on its own.'
          + (sendsAgain ? ' Send again rebuilds each one from what is on this device.' : '')
          + (reopens ? ' Reopen puts a sale back on the till, with the money it already holds, so it can be finished there.' : '')}</Text>
      </View>
      {rows.map(order => {
        const { orderId, displayId } = order.serverRefs ?? {};
        const storeId = orderId && !displayId ? ` · #${orderId}` : '';
        const label = `Orders · ${orderReference(order)}${storeId} · ${money(order.totalMinor, order.currency)}`;
        const reason = refusedReason(order, fmt);
        const answer: RowAnswer = canReopen(order) ? answers[order.id] ?? {} : {};
        const { collectMinor = 0, giveBackMinor = 0 } = answer.withoutCoupon ?? {};
        const settle = giveBackMinor > 0 ? `: ${money(giveBackMinor, order.currency)} to give back`
          : collectMinor > 0 ? `: ${money(collectMinor, order.currency)} to collect` : '';
        return (
          <View key={order.id} testID={`db-rejected-row-${order.id}`} className="gap-1">
            <View className="flex-row items-center gap-2">
              <Text className="flex-1 font-semibold">{label}</Text>
              {canDiscard(order) && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton testID={`db-rejected-menu-${order.id}`} accessibilityLabel="More actions" className="h-11 w-11"
                    disabled={busy}><MoreIcon size={18} strokeWidth={1.5} className="text-muted-foreground" /></IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem testID={`db-rejected-discard-${order.id}`} className="gap-2" onPress={() => setAsked(order.id)}>
                    <TrashIcon size={18} strokeWidth={1.5} className="text-destructive" />
                    <Text className="text-destructive">Discard</Text></DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
            </View>
            <Text>{reason}</Text>
            <Text>{`refused ${queuedAgo(order.updatedAt, now())}`}</Text>
            {isRequeueableOrder(order) && <Button variant="ghost" testID={`db-rejected-requeue-${order.id}`} disabled={busy} onPress={() => { void requeue(order.id); }}><Text>Send again</Text></Button>}
            {answer.text !== undefined && <Text testID={`db-rejected-reopen-error-${order.id}`}>{answer.text}</Text>}
            {canReopen(order) && !answer.final && <Button variant="ghost" testID={`db-rejected-reopen-${order.id}`} disabled={busy} onPress={() => { void reopen(order); }}><Text>Reopen</Text></Button>}
            {answer.withoutCoupon && <Button variant="ghost" testID={`db-rejected-reopen-without-${order.id}`} disabled={busy} onPress={() => { void reopen(order, true); }}><Text>{`Reopen without the coupon${settle}`}</Text></Button>}
            {asked === order.id && canDiscard(order) && <AlertDialog open onOpenChange={() => setAsked(null)}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this record from this device?</AlertDialogTitle>
                  <AlertDialogDescription testID="db-rejected-discard-body">Your store refused this sale. Discarding deletes it from this device for good.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel asChild onPress={() => setAsked(null)}>
                    <Button variant="outline" testID="db-rejected-discard-cancel"><Text>Cancel</Text></Button>
                  </AlertDialogCancel>
                  <AlertDialogAction asChild onPress={() => { void discard(order.id); }}>
                    <Button variant="destructive" testID="db-rejected-discard-confirm"><Text>Delete</Text></Button>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </View>
        );
      })}
    </View>
  );
}
