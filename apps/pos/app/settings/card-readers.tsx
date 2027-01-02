import { useCallback, useEffect, useState } from 'react';
import { Redirect } from 'expo-router';
import { CatalogueUnavailable } from '../../components/catalogue-unavailable';
import { CardReadersSettings, type CardReadersLoad } from '../../components/settings/card-readers-settings';
import { useSession } from '../../lib/auth/session-context';
import { useRequestContext } from '../../lib/auth/request-context';
import { useCatalogue } from '../../lib/catalogue/catalogue-context';
import { useChosenReaders } from '../../lib/card-readers/smart-readers';
export { AreaErrorBar as ErrorBoundary } from '../../components/inline-error-boundary';

export default function CardReadersSettingsRoute() {
  const { session, ready } = useSession();
  const { catalogue, error } = useCatalogue();
  const connector = catalogue?.connector;
  const context = useRequestContext(connector, session);
  const [load, setLoad] = useState<CardReadersLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!connector?.paymentMethods) {
      setLoad({ status: 'ready', methods: [] });
      return;
    }
    let cancelled = false;
    setLoad({ status: 'loading' });
    void connector.paymentMethods(context()).then(methods => {
      if (!cancelled) setLoad({ status: 'ready', methods });
    }, error => {
      if (!cancelled) setLoad({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    });
    return () => { cancelled = true; };
  }, [connector, context, attempt]);
  // Counts from this render's attempt, so two calls before the next render start one read.
  const retry = useCallback(() => { setLoad({ status: 'loading' }); setAttempt(attempt + 1); }, [attempt]);
  const failed = load.status === 'error';
  useEffect(() => {
    if (!failed) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [failed, retry]);
  const [chosen, choose] = useChosenReaders(session?.site.home);
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  if (!catalogue) return <CatalogueUnavailable message={error ?? `Connecting to ${session.site.name}…`} />;
  return <CardReadersSettings load={load} chosen={chosen} onChoose={choose} onRetry={retry} />;
}
