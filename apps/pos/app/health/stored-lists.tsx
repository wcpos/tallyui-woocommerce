import { Redirect } from 'expo-router';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { StoredListsScreen } from '../../components/stored-lists-screen';
import { useSession } from '../../lib/auth/session-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
import { databaseName } from '../../lib/catalogue/start-catalogue';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function HealthStoredLists() {
  const { session, ready } = useSession();
  const { catalogue, error } = useCatalogue();
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />;
  if (!catalogue.missing.parkedCarts && !catalogue.missing.receiptEmails) return <Redirect href="/catalogue" />;
  return <StoredListsScreen key={databaseName(session)} catalogue={catalogue} databaseName={databaseName(session)} />;
}
