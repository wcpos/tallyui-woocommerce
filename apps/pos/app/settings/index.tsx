import { Redirect, type Href } from 'expo-router';
import { SETTINGS_DEFAULT_HREF } from '../../components/settings/settings-navigation';
import { useSession } from '../../lib/auth/session-context';
import { useIsWide } from '../../lib/layout/wide';

// v2 `NavigationAreaIndex`: wide opens on General; a phone stays here, where the layout draws the page list.
export default function SettingsIndex() {
  const { session, ready } = useSession();
  const wide = useIsWide();
  if (!ready) return null;
  if (!session) return <Redirect href="/connect" />;
  return wide ? <Redirect href={SETTINGS_DEFAULT_HREF as Href} /> : null;
}
