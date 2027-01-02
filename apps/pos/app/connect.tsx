import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ConnectForm } from '../components/connect-form';
import { SavedSites } from '../components/saved-sites';
import { readPluginOutdated } from '../lib/auth/plugin-version';
import { signInEnded } from '../lib/auth/session';
import { useSession } from '../lib/auth/session-context';

export default function Connect() {
  const { session, startSignIn, savedSites, signInSaved, startSignInAt, removeSaved, removeSavedSite } = useSession();
  const router = useRouter();
  const { error } = useLocalSearchParams<{ error?: string }>();
  // The browser's Forward brings this page back over a live till: leave it, so no other cashier opens there (#750).
  // First render only: a session that comes later is Open POS's, which navigates by itself.
  const [leave] = useState(session !== null && !error);
  useFocusEffect(useCallback(() => { if (leave) router.dismissTo('/catalogue'); }, [leave, router]));
  if (leave) return null;
  // v2 connect.tsx:57-58: the open form folds the sites; expanding one closes it.
  return <ConnectForm startSignIn={startSignIn} signInError={error}
    saved={savedSites.length > 0 ? fold => <SavedSites {...fold} sites={savedSites} signInEnded={cashier => signInEnded(cashier)}
      pluginOutdated={site => readPluginOutdated(site.wpApiUrl)}
      // Not replace: a till still mounted under the signed-out page would get a second one on top of it (#750).
      onOpenPos={async (home, uuid) => { if (await signInSaved(home, uuid)) router.dismissTo('/catalogue'); }}
      onSignInAt={startSignInAt} onRemoveUser={removeSaved} onRemoveSite={removeSavedSite} /> : undefined} />;
}
