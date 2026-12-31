import { Redirect, useRouter } from 'expo-router';
import { CatalogueUnavailable } from '../components/catalogue-unavailable';
import { ReportsDenied } from '../components/reports-denied';
import { ReportsScreen } from '../components/reports-screen';
import { SessionHoldBanner } from '../components/session-hold-banner';
import { reportsBlockedReason } from '../lib/auth/capabilities';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';

// As on the till, a screen render error leaves the navigation rail usable.
export { RouteErrorScreen as ErrorBoundary } from '../components/route-error-screen';

export default function Reports() {
  const { session, ready } = useSession();
  const { catalogue, cashier, error } = useCatalogue();
  const router = useRouter();
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <>
    <SessionHoldBanner />
    <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />
    </>
  );
  const onBack = () => { router.canGoBack() ? router.back() : router.replace('/catalogue'); };
  const reason = reportsBlockedReason(cashier ?? catalogue.cashier);
  if (reason !== undefined) return <><SessionHoldBanner /><ReportsDenied reason={reason} onBack={onBack} /></>;
  return <><SessionHoldBanner /><ReportsScreen storeName={catalogue.store.name} currency={catalogue.store.currency} locale={catalogue.store.locale}
    onBack={onBack} /></>;
}
