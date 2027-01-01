import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Switch, Text } from '@tallyui/components';
import { emailOrderId, emailsOfOrder, queueReceiptEmail } from '../lib/receipts/receipt-emails';
import type { ReceiptEmail as EmailRequest, ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { toast } from '../lib/toast/toast';

/** How long the dialog waits for the store's answer. A slow mail server must not hold the till: the request stays queued. */
const ANSWER_WAIT_MS = 15_000;
// v2 email.tsx:98: receipt.email_queued and its detail.
const toastQueued = () => toast({ type: 'success', title: 'Receipt email queued', description: 'It will send as soon as this device can reach your store.' });

// WCPOS v2's receipt/email.tsx dialog behind receipt-actions.tsx's Email Receipt button.
export function ReceiptEmail({ collection, orderId, defaultEmail, localOnly = false, storeOrderId }: {
  collection: ReceiptEmailCollection; orderId: string; defaultEmail: string;
  /** v2's localOnly: the store has not confirmed this sale yet, so the dialog reads as offline. */
  localOnly?: boolean;
  /** The store's order id, when the receipt is a store order's. */
  storeOrderId?: string;
}) {
  const [requests, setRequests] = useState<EmailRequest[]>([]);
  const request = requests[0];
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(defaultEmail);
  const [saveToBilling, setSaveToBilling] = useState(false);
  const [error, setError] = useState<string>();
  const [replaces, setReplaces] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<Pick<EmailRequest, 'id' | 'queuedAt'>>();
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  /** How often the cashier closed the dialog: a request belongs to the dialog it was sent from. */
  const closed = useRef(0);
  useEffect(() => {
    let unsent = new Set<string>();
    const subscription = emailsOfOrder(collection, orderId).$.subscribe(docs => {
      const rows = docs.filter(doc => emailOrderId(doc.id) === orderId).map(doc => doc.toJSON());
      // v2 email.tsx:144 toasts Email sent for a send it saw; a request already sent on mount stays quiet.
      for (const row of rows) {
        if (row.status === 'sent' && unsent.has(row.id)) toast({ type: 'success', title: 'Email sent' });
      }
      unsent = new Set(rows.filter(row => row.status !== 'sent').map(row => row.id));
      setRequests(rows.sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)));
    });
    return () => subscription.unsubscribe();
  }, [collection, orderId]);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const offline = localOnly || !online;
  useEffect(() => {
    if (!waiting) return;
    const answer = requests.find(row => row.id === waiting.id && row.queuedAt === waiting.queuedAt);
    const unreachable = answer?.status === 'queued' && answer.attempts > 0;
    if (answer?.status === 'failed') { setError(answer.error); setReplaces(answer.id); }
    else if (answer?.status === 'sent') setOpen(false); // The subscription above says Email sent.
    else if (unreachable || offline || !open) { toastQueued(); setOpen(false); }
    else return;
    setWaiting(undefined);
  }, [waiting, requests, offline, open]);
  useEffect(() => {
    if (!waiting) return;
    // Closing ends the wait above, as Cancel does.
    const timer = setTimeout(() => setOpen(false), ANSWER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const sending = !offline && (busy || !!waiting);
  const reasonInDialog = open && !!error && error === request?.error;
  // The order's billing email: the call site passes the sale customer's address, which connector-woocommerce
  // writes to the order's billing.email on create (v2 email.tsx defaults the field to orderData.billing?.email).
  const billingEmail = defaultEmail.trim();
  const replacesBilling = saveToBilling && billingEmail !== '' && billingEmail !== email.trim();

  function show() {
    setEmail(defaultEmail);
    setSaveToBilling(false);
    setError(undefined);
    setReplaces(undefined);
    setOpen(true);
  }

  function close() {
    closed.current += 1;
    setOpen(false);
  }

  async function send() {
    const dialog = closed.current;
    setError(undefined);
    setBusy(true);
    try {
      // The switch rides on the queue row; the sender passes it to the store (v2 email.tsx saveToBilling).
      const row = await queueReceiptEmail(collection, orderId, email, undefined, { saveToBilling, storeOrderId, replaces });
      if (dialog !== closed.current) toastQueued();
      else if (offline) {
        toastQueued();
        setOpen(false);
      } else setWaiting({ id: row.id, queuedAt: row.queuedAt });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (dialog === closed.current) setError(message);
      else toast({ type: 'error', title: 'Receipt email not saved', description: message });
    } finally {
      setBusy(false);
    }
  }

  if (request?.status === 'sending' && !open) return <Text>Sending the receipt…</Text>;
  return (
    <View testID="receipt-email" className="gap-2 py-4">
      {request?.status === 'failed' && !reasonInDialog ? <Text testID="receipt-email-failed-address">
        {`Not sent to ${request.email}.`}
      </Text> : null}
      {request?.error && !reasonInDialog ? <Text accessibilityRole="alert">{request.error}</Text> : null}
      <Button testID="receipt-email-button" variant="outline" onPress={show}><Text>Email Receipt</Text></Button>
      {open && <Dialog open onOpenChange={next => { if (!next) close(); }}>
        <DialogContent className="w-full max-w-lg">
          <DialogHeader><DialogTitle>Email Receipt</DialogTitle></DialogHeader>
          <View className="gap-2">
            <Text>Email Address</Text>
            <Input><Input.Field testID="receipt-email-address" value={email} onChangeText={setEmail}
              accessibilityLabel="Email Address" keyboardType="email-address" autoCapitalize="none" /></Input>
          </View>
          <View className="flex-row items-center gap-2">
            <Switch size="sm" testID="receipt-email-save-to-billing" accessibilityLabel="Save email to the customer"
              checked={saveToBilling} onCheckedChange={setSaveToBilling} />
            <Text>Save email to the customer</Text>
          </View>
          {replacesBilling ? <Text testID="receipt-email-billing-replaces" className="text-muted-foreground">
            {`Replaces ${billingEmail} on this order’s billing address.`}
          </Text> : null}
          {offline ? <Text testID="receipt-email-offline-notice" className="text-muted-foreground">
            This device can’t reach your store right now. The receipt will be emailed automatically when the connection returns.
          </Text> : null}
          {error ? <Text testID="receipt-email-error" accessibilityRole="alert" className="text-destructive">{error}</Text> : null}
          <DialogFooter>
            <Button testID="dialog-footer-close" variant="outline" onPress={close}><Text>Cancel</Text></Button>
            <Button testID="receipt-email-send" disabled={busy || !!waiting} aria-busy={sending} onPress={() => { void send(); }}>
              <Text>{offline ? 'Send when online' : sending ? 'Sending…' : 'Send'}</Text>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </View>
  );
}
