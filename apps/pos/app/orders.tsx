import { useMemo } from 'react';
import { Redirect, usePathname, useRouter } from 'expo-router';
import type { SyncContext } from '@tallyui/core';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { OrdersScreen } from '../components/orders-screen';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { canViewOthersSales } from '../lib/auth/capabilities';
import { deviceCashiers } from '../lib/auth/cashier-name';
import { deriveUserCapabilities } from '../lib/auth/capabilities';
import { useSession } from '../lib/auth/session-context';
import { useRequestContext } from '../lib/auth/request-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { orderHistorySource } from '../lib/orders/order-history';
import { receiptMailer } from '../lib/receipts/receipt-mailer';
import { useTillPaymentMethods } from '../lib/sale/till-payment-methods';
import { customerSource } from '../lib/customers/customer-source';
import { customerOptionPages } from '../lib/customers/use-customer-options';
import { SENDING_A_SALE, useStorageStop } from '../lib/storage-health';

// As on the till, a screen render error leaves the navigation rail usable.
export { RouteErrorScreen as ErrorBoundary } from '../components/route-error-screen';

export default function Orders() {
  const { session, cashiers, ready } = useSession();
  const { catalogue, cashier, error } = useCatalogue();
  const router = useRouter();
  // The web stack keeps Orders mounted under a pushed screen: it reads its rows again only while it shows.
  const shown = usePathname() === '/orders';
  const connector = catalogue?.connector;
  const context = useRequestContext(connector, session);
  const storage = useStorageStop(catalogue?.db);
  const siteUrl = session?.site.wcposApiUrl;
  const userId = session?.tokens.user.id;
  // One object for a cashier at a site, its token read at each request: a renewed token must not start the edit form
  // again and lose what the cashier was typing.
  const editContext = useMemo<SyncContext | null>(() => connector?.orderEdit && siteUrl !== undefined ? {
    connectorId: connector.id,
    baseUrl: siteUrl,
    get headers() { return context().headers; },
  } : null, [connector, context, siteUrl, userId]);
  const tillMethods = useTillPaymentMethods(connector, context);
  const history = useMemo(() => connector ? orderHistorySource(connector, context) : null, [connector, context]);
  const customers = useMemo(() => connector ? customerSource(connector, context) : null, [connector, context]);
  const customerPages = useMemo(() => customers ? customerOptionPages(customers) : undefined, [customers]);
  const mailer = useMemo(() => connector ? receiptMailer(connector, context) : null, [connector, context]);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <>
    <SessionHoldBanner />
    <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />
    </>
  );
  const { canReopenSales, canEditOrderStatus } = deriveUserCapabilities(cashier ?? catalogue.cashier);
  return <><SessionHoldBanner /><OrdersScreen shown={shown} onBack={() => { router.canGoBack() ? router.back() : router.replace('/catalogue'); }}
    onReview={() => router.push('/health/database')}
    storageRefuses={() => storage.refuses(SENDING_A_SALE)}
    orderEdit={connector?.orderEdit && editContext && canReopenSales
      ? { connector, context: editContext, customers, storageDegraded: storage.degraded, canEditOrderStatus } : undefined}
    canChangePayment={canReopenSales && !storage.degraded}
    paymentMethods={tillMethods.ready ? tillMethods.methods : undefined}
    receiptEmails={catalogue.receiptEmails} receiptEmailsMissing={catalogue.missing.receiptEmails} mailer={mailer}
    history={history} storeName={catalogue.store.name} storeId={String(catalogue.store.id)} cashierName={session.tokens.user.displayName} cashierId={String(session.tokens.user.id)}
    cashiers={deviceCashiers(session, cashiers ?? [])} canViewOthersSales={canViewOthersSales(cashier ?? catalogue.cashier)}
    customerPages={customerPages} /></>;
}
