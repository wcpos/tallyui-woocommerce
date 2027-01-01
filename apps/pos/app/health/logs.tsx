import { Redirect } from 'expo-router';
import { useEffect } from 'react';
import { markLogsRead } from '../../lib/logs/unread-errors';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { LogsScreen } from '../../components/logs-screen';
import { useRequestContext } from '../../lib/auth/request-context';
import { useSession } from '../../lib/auth/session-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
import { useSiteInfo } from '../../lib/health/use-site-info';
import { IDLE_OUTBOX_STATE, outboxSyncStats, waitsForStore } from '../../lib/logs/log-view';
import { useRegister } from '../../lib/register/register-context';
import { useOutbox } from '../../lib/sale/outbox-context';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function HealthLogs() {
  const { session, ready } = useSession();
  const { catalogue, error } = useCatalogue();
  const outbox = useOutbox();
  const blind = !!useRegister()?.blind;
  const siteInfo = useSiteInfo(useRequestContext(catalogue?.connector, session), Boolean(catalogue?.connector && session));
  const site = session?.site.home;
  // v2 unread-logs.tsx: the Logs screen calls markAsRead when it opens.
  useEffect(() => { if (site) markLogsRead(site); }, [site]);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />;
  return <LogsScreen collection={catalogue.logs} orders={outbox.enabled ? outbox.orders : null} storeName={catalogue.store.name} siteUrl={session.site.home}
    sync={outboxSyncStats(outbox.enabled ? outbox.state : IDLE_OUTBOX_STATE, undefined, waitsForStore(outbox))}
    runner={catalogue.cadence} siteInfo={siteInfo} hideDrawerFigures={blind} />;
}
