import { Redirect } from 'expo-router';
import { useSession } from '../../lib/auth/session-context';
import { useIsWide } from '../../lib/layout/wide';

// v2 health/index.tsx (`NavigationAreaIndex`): wide opens on Database; a phone stays here, where the layout draws the page list.
export default function HealthIndex() {
  const { session, ready } = useSession();
  const wide = useIsWide();
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  return wide ? <Redirect href="/health/database" /> : null;
}
