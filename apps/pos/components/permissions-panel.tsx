import { useEffect, useState } from 'react';
import { Button, Text } from '@tallyui/components';
import type { PermissionsRead, PermissionsRefresh } from '../lib/auth/permissions-refresh';
import { useIsOnline } from '../lib/online/online-status';
import { HealthSection } from './performance-screen';

// v2's texts (core.json health.permissions.*), except that this till keeps the last list on a refusal too, and may hold none.
// Nor does it say "Offline.": the button works only while the store counts as reachable.
const FAILURES = {
  offline: 'The store did not answer.',
  refused: "The store refused to give this cashier's permissions.",
  failed: 'Could not read permissions.',
};

function resultText(result: PermissionsRead): string {
  switch (result.kind) {
    case 'updated': return `Permissions updated: ${result.granted} granted, ${result.removed} removed.`;
    case 'unchanged': return 'Permissions are up to date.';
    case 'expired': return 'The session has expired. Sign in again to read permissions.';
    default: return `${FAILURES[result.kind]} ${result.kept
      ? 'The last known permissions are kept.' : 'Actions that need a permission stay off until they are read.'}`;
  }
}

/** v2 health/permissions-panel.tsx: reads the cashier's permissions again by hand and says what came of it. */
export function PermissionsPanel({ permissions }: { permissions: PermissionsRefresh }) {
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState('');
  const available = useIsOnline();
  useEffect(() => {
    const subscription = permissions.reading$.subscribe(setReading);
    return () => subscription.unsubscribe();
  }, [permissions.reading$]);
  const refresh = async () => {
    setMessage('');
    const result = await permissions.refresh();
    if (result) setMessage(resultText(result));
  };
  return (
    <HealthSection testID="health-permissions" title="Permissions" sub="Read again from the store when a sync shows they changed."
      action={<Button testID="health-permissions-refresh" variant="outline" size="sm" disabled={reading || !available}
        onPress={() => void refresh()}><Text>Refresh permissions</Text></Button>}>
      <Text testID="health-permissions-result" aria-live="polite" className="text-xs text-muted-foreground">{message}</Text>
    </HealthSection>
  );
}
