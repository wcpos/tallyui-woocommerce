// v2 core screens/main/update-required.tsx (GateScreen tone="warning", components gate-screen/index.tsx): the store's 426
// wcpos_update_required refusal, this app older than the store's plugin accepts. No Logo (the app has no mark).
import type { JSX, ReactNode } from 'react';
import { Platform } from 'react-native';
import { Button, Text } from '@tallyui/components';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { GateScreen } from './gate-screen';

const CODE = 'SYNC341'; // v2 core screens/main/update-required.tsx:11.

/** True only for the connector's 426 till-update refusal; a `fixedBy: 'till'` sign-in notice is not one. */
export function isTillUpdateRequired(notice?: { code: string; fixedBy?: string }): boolean {
  return notice?.code === 'till_update_required' && notice.fixedBy === 'till';
}

export function UpdateRequired({ onLogout }: { onLogout(): void }): JSX.Element {
  const web = Platform.OS === 'web';
  // v2 core.json gate.update_app.web / gate.update_app.native.
  const description = web
    ? 'The WCPOS plugin on your WordPress site is newer than the app in this tab. Reload the page to load the latest version.'
    : 'The WCPOS plugin on your WordPress site is newer than this app. Install the WCPOS app update on this device, then open it again. Unsent sales stay on this device.';
  return (
    <GateScreen testID="update-required" title="Update the POS app on this device." description={description} onLogout={onLogout} code={CODE}>
      {web && <Button testID="update-required-reload" className="w-full" onPress={() => window.location.reload()}><Text>Reload</Text></Button>}
    </GateScreen>
  );
}

/** v2 (app)/_layout.tsx:306-322 UpdateRequiredGate: below the catalogue, so it swaps only the screens, never the engine. */
export function UpdateRequiredGate({ children }: { children: ReactNode }): JSX.Element {
  const { notice } = useCatalogue();
  const { signOut } = useSession();
  return isTillUpdateRequired(notice) ? <UpdateRequired onLogout={signOut} /> : <>{children}</>;
}
