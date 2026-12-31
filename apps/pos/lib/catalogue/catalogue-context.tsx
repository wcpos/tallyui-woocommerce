import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { combineLatest } from 'rxjs';
import { ConnectorUnauthorizedError } from '@tallyui/core';
import type { CashierCapabilities } from '../auth/capabilities';
import { SessionExpiredError } from '../auth/session';
import { useSession } from '../auth/session-context';
import { storageStartMessage } from '../storage-start-failure';
import { startCatalogue } from './start-catalogue';
import type { Catalogue } from './start-catalogue';

interface CatalogueContextValue {
  catalogue: Catalogue | null;
  // The cashier's permissions of now; `catalogue.cashier` keeps those of the start.
  cashier?: CashierCapabilities;
  products: any[];
  // The products were read, and some are stored or their download has ended (a store may have none).
  productsLoaded?: boolean;
  // Their download has ended: a product that is not stored is not in the store.
  productsDownloaded?: boolean;
  status: 'idle' | 'starting' | 'syncing' | 'ready' | 'error';
  // Percent of the start done, only while status is 'starting'.
  progress?: number;
  notice?: { code: string; message?: string; fixedBy?: 'till' | 'store' };
  error?: string;
  // Starts again from the beginning; only with status 'error', when nothing local was opened yet.
  retry?: () => void;
}

/** The value outside a CatalogueProvider: compare with it to know that none is mounted. */
export const NO_CATALOGUE: CatalogueContextValue = { catalogue: null, products: [], productsLoaded: false, status: 'idle' };
export const CatalogueContext = createContext<CatalogueContextValue>(NO_CATALOGUE);
/** The value inside a provider while nothing was started for the session's cashier. Not NO_CATALOGUE: a provider is mounted. */
const NOTHING_STARTED: CatalogueContextValue = { ...NO_CATALOGUE };

export function CatalogueProvider({ children }: { children: ReactNode }): JSX.Element {
  const { session, hold, ready } = useSession();
  const [value, setValue] = useState(NOTHING_STARTED);
  // For whom `value` was set: a drawing for another cashier or store, or without a session, must not show it.
  const [owner, setOwner] = useState<{ home?: string; userId?: number }>({});
  const [attempt, setAttempt] = useState(0);
  // The sign-in the store refused at the last start, until a start with another token follows it.
  const [refusal, setRefusal] = useState<{ home: string; userId: number; token: string } | null>(null);
  const latestSession = useRef(session);
  const latestHold = useRef(hold);
  const active = useRef<{ catalogue: Catalogue; token: string } | null>(null);
  latestSession.current = session;
  latestHold.current = hold;
  const home = session?.site.home;
  const userId = session?.tokens.user.id;
  const token = session?.tokens.accessToken;

  useEffect(() => {
    // Whatever starts or ends here makes an earlier refusal history: another cashier or store gets this one start only.
    setRefusal(null);
    setOwner({ home, userId });
    const initialSession = latestSession.current;
    // Start only after the first refresh settles, so a start never runs on a token that refresh is replacing.
    if (!initialSession || !ready) {
      setValue(NOTHING_STARTED);
      return;
    }
    let disposed = false;
    let catalogue: Catalogue | undefined;
    let reached = 0;
    const subscriptions: { unsubscribe(): void }[] = [];
    setValue({ catalogue: null, products: [], productsLoaded: false, status: 'starting', progress: 5 });
    void (async () => {
      try {
        const started = await startCatalogue(initialSession, {
          onProgress: progress => {
            reached = progress;
            if (!disposed) setValue(previous => ({ ...previous, progress }));
          },
        });
        if (disposed) { await started.stop(); return; }
        catalogue = started;
        active.current = { catalogue: started, token: initialSession.tokens.accessToken };
        setValue({ catalogue: started, products: [], productsLoaded: false, status: 'syncing' });
        // The WooCommerce schema does not index name, so sort the plain documents here.
        subscriptions.push(combineLatest([started.db.products.find({ selector: {} }).$, started.productsDownloaded$]).subscribe(([docs, downloaded]) => {
          const products = docs.map(doc => doc.toJSON()).sort((a, b) => a.name.localeCompare(b.name));
          setValue(previous => ({ ...previous, products, productsLoaded: products.length > 0 || downloaded, productsDownloaded: downloaded }));
        }));
        subscriptions.push(started.cashier$.subscribe(cashier => setValue(previous => ({ ...previous, cashier }))));
        subscriptions.push(started.notice$.subscribe(notice => {
          setValue(previous => ({ ...previous, notice }));
          // As for the start's own 401 below: without a hold, one on the products alone shows no way to sign in.
          if (notice?.code === 'unauthorized' && active.current) latestHold.current(active.current.token);
        }));
        // Readiness follows the current products replication, so a Clear and Refresh holds the till at syncing.
        subscriptions.push(started.productsReady$.subscribe(ready => {
          if (disposed) return;
          setValue(previous => ({ ...previous, status: ready ? 'ready' : 'syncing' }));
        }));
      } catch (error) {
        // The store refused this sign-in at start (v2 holds the session on any 401): hold it so the banner offers Log in.
        // The connector's own check refuses with its own error; its 403 is not a hold, as signing in again returns the same user.
        const refused = error instanceof SessionExpiredError || (error instanceof ConnectorUnauthorizedError && error.status === 401);
        if (!disposed && refused) {
          latestHold.current(initialSession.tokens.accessToken);
          setValue(previous => ({ ...previous, status: 'error', progress: undefined, error: 'The store did not accept this sign-in. Log in again to load the catalogue.' }));
          // Below 50 percent only, as for `retry`: from there on the database may be half made.
          if (reached < 50) setRefusal({ home: initialSession.site.home, userId: initialSession.tokens.user.id, token: initialSession.tokens.accessToken });
          return;
        }
        if (!disposed) setValue(previous => ({
          ...previous, status: 'error', progress: undefined, error: storageStartMessage(error) ?? (error instanceof Error ? error.message : String(error)),
          // From 50 percent on the database may be half made, so only a page reload is a safe way to start again.
          // Once per start: a start that is running cannot be cancelled, and a second one would open the same database twice.
          retry: reached < 50 ? () => { if (!disposed) setAttempt(attempt + 1); } : undefined,
        }));
      }
    })();
    return () => {
      disposed = true;
      subscriptions.forEach(subscription => subscription.unsubscribe());
      active.current = null;
      if (catalogue) void catalogue.stop();
    };
  }, [home, userId, ready, attempt]);

  // The same cashier has another token than the refused one: start again, once per refusal. The refused start has ended by
  // then, so no two starts run side by side. The token may also have come in before the refusal did.
  useEffect(() => {
    if (!refusal || !token || refusal.home !== home || refusal.userId !== userId || refusal.token === token) return;
    setRefusal(null);
    setAttempt(previous => previous + 1);
  }, [refusal, home, userId, token]);

  useEffect(() => {
    if (active.current && active.current.catalogue === value.catalogue && token && active.current.token !== token) {
      active.current.token = token;
      active.current.catalogue.setAccessToken(token);
    }
  }, [value.catalogue, token]);

  // As React compares the effect's dependencies: the user id may be NaN.
  const owned = owner.home === home && Object.is(owner.userId, userId);
  return <CatalogueContext.Provider value={owned ? value : NOTHING_STARTED}>{children}</CatalogueContext.Provider>;
}

export function useCatalogue(): CatalogueContextValue {
  return useContext(CatalogueContext);
}
