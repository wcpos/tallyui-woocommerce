import { useEffect, useMemo, useRef, useState } from 'react';
import type { ShippingMethodOption, SyncContext, TallyConnector } from '@tallyui/core';
import { fetchWithDeadline } from '../online/fetch-with-deadline';

const KEY = 'tallywoo.shipping_methods.v1';

function storedLists(): Record<string, ShippingMethodOption[]> {
  try {
    const lists = JSON.parse(globalThis.localStorage.getItem(KEY) ?? '{}');
    return lists && typeof lists === 'object' && !Array.isArray(lists) ? lists : {};
  } catch { return {}; }
}

export function useShippingMethods(connector: TallyConnector | undefined, context: () => SyncContext): readonly ShippingMethodOption[] {
  const latest = useRef(context);
  latest.current = context;
  const warned = useRef(false);
  let baseUrl: string | undefined;
  try { if (connector?.shippingMethods) baseUrl = context().baseUrl; }
  catch { /* read handles a missing token like any other failure. */ }
  const kept = useMemo(() => {
    const rows = connector?.shippingMethods && baseUrl !== undefined ? storedLists()[baseUrl] : [];
    return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && row.id !== '' && typeof row.label === 'string') : [];
  }, [connector, baseUrl]);
  const [answer, setAnswer] = useState<{ connector: TallyConnector; baseUrl: string; methods: ShippingMethodOption[] }>();

  useEffect(() => {
    setAnswer(undefined);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      if (!connector?.shippingMethods) return;
      try {
        const request = latest.current();
        const methods = await connector.shippingMethods({ ...request, fetch: fetchWithDeadline });
        if (cancelled) return;
        setAnswer({ connector, baseUrl: request.baseUrl, methods });
        try { globalThis.localStorage.setItem(KEY, JSON.stringify({ ...storedLists(), [request.baseUrl]: methods })); }
        catch { /* The list still works for this sale. */ }
      } catch (error) {
        if (cancelled) return;
        if (!warned.current) console.warn('shipping methods:', error);
        warned.current = true;
        timer = setTimeout(read, 60_000);
      }
    }
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [connector, baseUrl]);

  return answer && answer.connector === connector && answer.baseUrl === baseUrl ? answer.methods : kept;
}
