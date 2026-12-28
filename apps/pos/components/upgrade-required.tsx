import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { Button, Text } from '@tallyui/components';
import { readPluginOutdated } from '../lib/auth/plugin-version';
import { useSession } from '../lib/auth/session-context';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { GateScreen } from './gate-screen';

export function UpgradeRequired({ checking, onCheckAgain, onLogout }: {
  checking: boolean; onCheckAgain(): void; onLogout(): void;
}): JSX.Element {
  return (
    <GateScreen testID="upgrade-required" title="Update the WCPOS plugin on your WordPress site."
      description="The POS app on this device is newer than the plugin the store is running. In WordPress open Plugins, update WCPOS, then log in again."
      onLogout={onLogout} code={checking ? undefined : 'AUTH331'}>
      <Button testID="upgrade-required-check-again" className="w-full" disabled={checking} onPress={onCheckAgain}>
        <Text>{checking ? 'Checking…' : 'Check again'}</Text>
      </Button>
    </GateScreen>
  );
}

export function UpgradeRequiredGate({ children }: { children: ReactNode }): JSX.Element {
  const { status, retry } = useCatalogue();
  const { session, signOut } = useSession();
  const failed = status === 'error' && session ? retry : undefined;
  const wpApiUrl = session?.site.wpApiUrl;
  const userId = session?.tokens.user.id;
  const asked = useRef<(() => void) | undefined>(undefined);
  const [gate, setGate] = useState<{ retry: () => void; wpApiUrl: string; userId?: number; checking: boolean }>();

  useEffect(() => {
    // Each failed start has its own retry. A session switch can render once with the previous retry.
    if (!failed || !wpApiUrl || asked.current === failed) return;
    asked.current = failed;
    void readPluginOutdated(wpApiUrl).then(old => {
      if (old && asked.current === failed) setGate({ retry: failed, wpApiUrl, userId, checking: false });
    });
  }, [failed, wpApiUrl, userId]);

  const current = gate && gate.retry === failed && gate.wpApiUrl === wpApiUrl && gate.userId === userId ? gate : undefined;
  useEffect(() => {
    if (!current?.checking) return;
    let cancelled = false;
    void readPluginOutdated(current.wpApiUrl).then(old => {
      if (cancelled) return;
      if (old === false) {
        setGate(undefined);
        current.retry();
      } else setGate({ ...current, checking: false });
    });
    return () => { cancelled = true; };
  }, [current]);

  return current
    ? <UpgradeRequired checking={current.checking} onCheckAgain={() => setGate({ ...current, checking: true })} onLogout={signOut} />
    : <>{children}</>;
}
