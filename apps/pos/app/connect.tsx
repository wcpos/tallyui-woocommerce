import { useLocalSearchParams, useRouter } from 'expo-router';
import { ConnectForm } from '../components/connect-form';
import { SavedSites } from '../components/saved-sites';
import { useSession } from '../lib/auth/session-context';

export default function Connect() {
  const { startSignIn, savedSites, signInSaved, startSignInAt, removeSaved, removeSavedSite } = useSession();
  const router = useRouter();
  const { error } = useLocalSearchParams<{ error?: string }>();
  // v2 connect.tsx:57-58: the open form folds the sites; expanding one closes it.
  return <ConnectForm startSignIn={startSignIn} signInError={error}
    saved={savedSites.length > 0 ? fold => <SavedSites {...fold} sites={savedSites}
      // Not replace: a till still mounted under the signed-out page would get a second one on top of it (#750).
      onOpenPos={async (home, uuid) => { await signInSaved(home, uuid); router.dismissTo('/catalogue'); }}
      onSignInAt={startSignInAt} onRemoveUser={removeSaved} onRemoveSite={removeSavedSite} /> : undefined} />;
}
