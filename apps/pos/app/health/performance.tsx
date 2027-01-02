import { Redirect } from 'expo-router';
import { Text } from '@tallyui/components';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { HealthSection, PerformanceScreen } from '../../components/performance-screen';
import { PerformanceSync } from '../../components/performance-sync';
import { useSession } from '../../lib/auth/session-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function HealthPerformance() {
  const { session, ready } = useSession();
  const { catalogue, error, notice, status } = useCatalogue();
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return (
    <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />
  );
  // v2 reads the engine's state; here, the pull notice and the catalogue's own status.
  return (
    <PerformanceScreen metrics={catalogue.requestMetrics} healthy={!notice && status !== 'error'}>
      {catalogue.syncCadence ? <PerformanceSync collection={catalogue.syncCadence} runner={catalogue.cadence} />
        : <HealthSection testID="sync-section" title="Sync">
          <Text testID="sync-interval-missing" className="text-sm text-muted-foreground">
            The sync interval could not be loaded. The balanced setting is used.</Text>
        </HealthSection>}
    </PerformanceScreen>
  );
}
