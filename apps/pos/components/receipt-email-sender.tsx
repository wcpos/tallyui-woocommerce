import { useMemo } from 'react';
import { useRequestContext } from '../lib/auth/request-context';
import type { Session } from '../lib/auth/session';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import type { Catalogue } from '../lib/catalogue/start-catalogue';
import { useReceiptEmailSender } from '../lib/receipts/receipt-emails';
import { receiptMailer } from '../lib/receipts/receipt-mailer';
import { useOutbox } from '../lib/sale/outbox-context';

/** The app's one sender of queued receipt emails. It sits above the screens, so a queued email goes out from any of them. */
export function ReceiptEmailSender() {
  const { session } = useSession();
  const { catalogue } = useCatalogue();
  // Unmounted at sign-out and keyed by store, so a send already under way keeps the session it started with.
  return session && catalogue ? <StoreSender key={session.site.home} session={session} catalogue={catalogue} /> : null;
}

function StoreSender({ session, catalogue: { connector, receiptEmails } }: { session: Session; catalogue: Catalogue }) {
  const outbox = useOutbox();
  const context = useRequestContext(connector, session);
  const mailer = useMemo(() => receiptMailer(connector, context), [connector, context]);
  useReceiptEmailSender({ collection: receiptEmails, mailer, orders: outbox.enabled ? outbox.orders : null });
  return null;
}
