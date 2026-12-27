import { useEffect, useRef, useState } from 'react';
import { readWooSiteInfo, type WooSiteInfo } from '@tallyui/connector-woocommerce';
import type { SyncContext } from '@tallyui/core';
import { fetchWithDeadline } from '../online/fetch-with-deadline';
import { useIsOnline } from '../online/online-status';

/** The versions the store runs, read once for each `context` while `enabled`; undefined until the store has answered.
 *  A failed read is tried again only when the till comes back online. */
export function useSiteInfo(context: () => SyncContext, enabled: boolean): WooSiteInfo | undefined {
  const online = useIsOnline();
  const wasOnline = useRef(online);
  const latest = useRef<{ context: () => SyncContext; failed: boolean } | undefined>(undefined);
  const [answer, setAnswer] = useState<{ context: () => SyncContext; info: WooSiteInfo }>();
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (!enabled) return;
    if (latest.current?.context === context && !(cameBack && latest.current.failed)) return;
    const read = { context, failed: false };
    latest.current = read;
    void readWooSiteInfo({ ...context(), fetch: fetchWithDeadline }).then(info => {
      // A newer read or an unmount has taken this one's place.
      if (latest.current !== read) return;
      if (info) setAnswer({ context, info });
      else read.failed = true;
    });
  }, [context, enabled, online]);
  useEffect(() => () => { latest.current = undefined; }, []);
  return answer?.context === context ? answer.info : undefined;
}
