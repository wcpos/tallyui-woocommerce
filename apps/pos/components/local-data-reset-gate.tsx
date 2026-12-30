import { useEffect, useState, type JSX, type ReactNode } from 'react';
import { isLocalDataResetScheduled, runLocalDataReset } from '../lib/local-data-reset';
import { holdTill } from '../lib/till-hold';

export function LocalDataResetGate({
  children, reset = () => runLocalDataReset(), reload = () => globalThis.location?.reload(),
}: { children: ReactNode; reset?: () => Promise<void>; reload?: () => void }): JSX.Element | null {
  const [scheduled] = useState(() => isLocalDataResetScheduled());
  useEffect(() => {
    if (!scheduled) return;
    // Never released: another tab must not get a half-cleared till, and the page load at the end lets it go.
    holdTill('reset');
    void reset().finally(reload).catch(() => {});
  }, []);
  return scheduled ? null : <>{children}</>;
}
