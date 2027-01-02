import { useMemo } from 'react';
import { Redirect, usePathname, useRouter, type Href } from 'expo-router';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { MissingListsNotice } from '../components/missing-lists-notice';
import { SaleScreen } from '../components/sale-screen';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { StoreSettingsGate } from '../components/store-settings-gate';
import { useTillStoreSettingsState } from '../lib/sale/store-settings-context';
import { useSession } from '../lib/auth/session-context';
import { useRequestContext } from '../lib/auth/request-context';
import { cashierOptions } from '../lib/cashier/cashier-options';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { customerSource } from '../lib/customers/customer-source';
import { useDefaultCustomer, useDefaultCustomerSetting } from '../lib/customers/default-customer';
import { receiptMailer } from '../lib/receipts/receipt-mailer';
import { SessionExpiredError } from '../lib/auth/session';
import { databaseName } from '../lib/catalogue/start-catalogue';

// v2 (pos)/_layout.tsx:8,95-100: the register's own boundary, below the rail, so a throw shows the gate beside it.
export { RouteErrorScreen as ErrorBoundary } from '../components/route-error-screen';

// The localStorage key for a cashier's cart held across a switch.
const HELD_CART_PREFIX = 'tallywoo.held-cart.';

export default function Catalogue() {
  const { session, ready, signOut, leaveAndSignOut, cashiers, switchCashier, removeCashier, startAddCashier } = useSession();
  const store = useTillStoreSettingsState();
  const { catalogue, cashier, products, productsLoaded, productsDownloaded, status, notice, error } = useCatalogue();
  const router = useRouter();
  // The web stack keeps the till mounted under a pushed screen (display none): its Alt+F and its wedge claim are live
  // only while it shows.
  const tillShown = usePathname() === '/catalogue';
  const connector = catalogue?.connector;
  const context = useRequestContext(connector, session);
  const customers = useMemo(() => connector ? customerSource(connector, context) : null, [connector, context]);
  const mailer = useMemo(() => connector ? receiptMailer(connector, context) : null, [connector, context]);
  const [defaultSetting] = useDefaultCustomerSetting(session?.site.home, catalogue?.store);
  const defaultCustomer = useDefaultCustomer(defaultSetting, session?.tokens.user, customers?.get, session?.site.home);
  const couponCollections = useMemo(() => catalogue ? { coupons: catalogue.coupons, products: catalogue.db.products } : undefined, [catalogue]);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <>
    <SessionHoldBanner />
    {error
      ? <CatalogueUnavailable message={error} onSignOut={() => { signOut(); router.replace('/connect'); }} />
      : <CatalogueUnavailable message={`Connecting to ${session.site.name}…`} />}
    </>
  );
  return (
    <>
    <SessionHoldBanner />
    <MissingListsNotice key={databaseName(session)} missing={catalogue.missing} parkedCameBack={catalogue.parkedCameBack}
      databaseName={databaseName(session)} onShow={() => router.push('/health/stored-lists' as Href)} />
    <StoreSettingsGate store={store}>{(settings) => <SaleScreen
      storeSettings={settings}
      storeTax={catalogue.store}
      connector={catalogue.connector}
      customers={customers}
      defaultCustomer={defaultCustomer}
      mailer={mailer}
      receiptEmails={catalogue.receiptEmails}
      receiptEmailsMissing={catalogue.missing.receiptEmails}
      parkedCarts={catalogue.parkedCarts}
      parkedCartsMissing={catalogue.missing.parkedCarts}
      currency={catalogue.store.currency}
      locale={catalogue.store.locale}
      multiplePayments={catalogue.capabilities?.multiplePayments === true}
      capabilities={catalogue.capabilities}
      couponCollections={couponCollections}
      cashier={cashier ?? catalogue.cashier}
      products={products}
      productsLoaded={productsLoaded}
      productsDownloaded={productsDownloaded}
      storeName={catalogue.store.name}
      adminUrl={`${session.site.home}/wp-admin`}
      siteHome={session.site.home}
      searchChord={tillShown}
      scanActive={tillShown}
      cashierName={session.tokens.user.displayName}
      cashierRef={String(session.tokens.user.id)}
      cashiers={cashierOptions(cashiers)}
      onSwitchCashier={async uuid => {
        const name = cashiers.find(c => c.tokens.user.uuid === uuid)?.tokens.user.displayName ?? 'This cashier';
        try {
          return await switchCashier(uuid);
        } catch (error) {
          return error instanceof SessionExpiredError
            ? `${name}'s sign-in has expired. Use Another account to sign them in again.`
            : 'Could not switch cashier. Check the connection and try again.';
        }
      }}
      onAddCashier={startAddCashier}
      onRemoveCashier={removeCashier}
      heldCartKey={`${HELD_CART_PREFIX}${databaseName(session)}`}
      status={status}
      notice={notice}
      onSync={catalogue ? async () => { catalogue.replication.reSync(); await catalogue.replication.awaitInSync(); } : undefined}
      onClearAndSync={catalogue ? () => catalogue.clearAndSync('products') : undefined}
      onSignOut={leaveAndSignOut}
      onOpenProducts={() => router.push('/products')}
      onOpenOrders={() => router.push('/orders')}
      onOpenCoupons={() => router.push('/coupons')}
      onOpenCustomers={() => router.push('/customers')}
      onOpenReports={() => router.push('/reports')}
      // v2 apps/main/app/(app)/(drawer)/_layout.tsx:138: the drawer opens Health's index (page list on a phone, Database when wide).
      onOpenHealth={() => router.push('/health' as Href)}
      onOpenDatabaseHealth={() => router.push('/health/database' as Href)}
      onOpenSettings={() => router.push('/settings' as Href)}
      onOpenTaxSettings={() => router.push('/settings/tax' as Href)}
      onOpenSupport={() => router.push('/support' as Href)}
    />}</StoreSettingsGate>
    </>
  );
}
