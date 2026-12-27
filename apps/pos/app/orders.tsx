import { useMemo } from 'react';
import { Redirect, useRouter } from 'expo-router';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { OrdersScreen } from '../components/orders-screen';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { canViewOthersSales } from '../lib/auth/capabilities';
import { deviceCashiers } from '../lib/auth/cashier-name';
import { useSession } from '../lib/auth/session-context';
import { useRequestContext } from '../lib/auth/request-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { orderHistorySource } from '../lib/orders/order-history';
import { receiptMailer } from '../lib/receipts/receipt-mailer';
import { useTillPaymentMethods } from '../lib/sale/till-payment-methods';
import { customerSource } from '../lib/customers/customer-source';

// As on the till, a screen render error leaves the navigation rail usable.
export { RouteErrorScreen as ErrorBoundary } from '../components/route-error-screen';

export default function Orders() {
  const { session, cashiers, ready } = useSession();
  const { catalogue, error } = useCatalogue();
  const router = useRouter();
  const connector = catalogue?.connector;
  const context = useRequestContext(connector, session);
  const tillMethods = useTillPaymentMethods(connector, context);
  const history = useMemo(() => connector ? orderHistorySource(connector, context) : null, [connector, context]);
  const customers = useMemo(() => connector ? customerSource(connector, context) : null, [connector, context]);
  const mailer = useMemo(() => connector ? receiptMailer(connector, context) : null, [connector, context]);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <>
    <SessionHoldBanner />
    <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />
    </>
  );
  return <><SessionHoldBanner /><OrdersScreen onBack={() => { router.canGoBack() ? router.back() : router.replace('/catalogue'); }}
    onReview={() => router.push('/health/database')}
    paymentMethods={tillMethods.ready ? tillMethods.methods : undefined}
    receiptEmails={catalogue.receiptEmails} mailer={mailer}
    history={history} storeName={catalogue.store.name} storeId={String(catalogue.store.id)} cashierName={session.tokens.user.displayName} cashierId={String(session.tokens.user.id)}
    cashiers={deviceCashiers(session, cashiers ?? [])} canViewOthersSales={canViewOthersSales(catalogue.cashier)}
    onCustomerSearch={customers ? text => customers.search(text).then(found => found.map(({ id, name }) => ({ id, name }))) : undefined} /></>;
}
