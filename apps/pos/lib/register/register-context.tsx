import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { RegisterInfo } from '@tallyui/core';
import { adoptStoreCounters, bindRegister, ensureRegister, readBoundRegister, RegisterTenderInProgressError, unbindRegister, useRegisterSession, type RegisterSessionCollection, type TillSession, type UseRegisterSessionOptions } from '@tallyui/pos';
import { canViewExpectedCash } from '../auth/capabilities';
import { cashierNameFor, deviceCashiers } from '../auth/cashier-name';
import { useSession } from '../auth/session-context';
import { NO_CATALOGUE, useCatalogue } from '../catalogue/catalogue-context';
import type { Catalogue } from '../catalogue/start-catalogue';
import { useIsOnline } from '../online/online-status';
import { useReportContext } from '../reports/store-read';
import { useOutbox } from '../sale/outbox-context';
import { ordersDatabaseName } from '../sale/order-store';
import { useStoreZone } from '../sale/store-settings-context';
import { SOFTWARE_VERSION } from '../software';
import { deviceTime, libraryZone } from '../time/store-zone';
import { toast } from '../toast/toast';
import { chooseRegister, unfinishedOutside } from './register-binding';
import { REGISTER_ID } from './register-id';
import { useRegisterSessionsSetting } from './register-setting';
import { withOwnClosures } from './store-counters';

type LiveSaleView = NonNullable<UseRegisterSessionOptions['liveSale']>;
type Register = ReturnType<typeof useRegisterSession> & {
  bindLiveSale: (view: LiveSaleView | null) => void;
  boundRegisterId: string | null;
  registerName: string | null;
  setTenderInProgress: (on: boolean) => void;
  setting: boolean;
  /** Whether the device stored it. */
  setSetting: (on: boolean) => boolean;
  /** The store's registers; empty until read, and for a store that has none. */
  registers: RegisterInfo[];
  registerList: 'loading' | 'ready' | 'unreachable';
  /** Sessions are on and no register is bound: the till must not sell. */
  unbound: boolean;
  pickRegister: (id: string) => void;
  /** Leaves a bound register that refuses to open because its store has another currency. */
  chooseAnotherRegister: () => void;
  /** Moves a bound till with no unfinished session to another register; true only when it moved. Never rejects. */
  switchRegister: (id: string) => Promise<boolean>;
  retryRegisters: () => void;
  /** Reads a list that is `ready` once more and shows the answer; the till's own register never changes by it. */
  refreshRegisters: () => void;
  /** The register this device made for itself, used at a store without registers. */
  deviceRegisterId: string | null;
  /** The float the store configured on the bound register. */
  configuredFloatMinor: number | null;
};
type Host = RegisterSessionCollection;
const NO_REGISTERS: RegisterInfo[] = [];
/** How long the store may take to send its register list before the till offers Try again; v2 waits as long (use-api-discovery.ts:230). */
export const REGISTER_LIST_WAIT_MS = 15_000;
/** Why a till with an unfinished session keeps its register; the cashier sheet says the same. */
export const closeBeforeSwitching = (name: string | null) => `Close ${name ?? 'This till'} before switching registers.`;
const RegisterContext = createContext<Register | null>(null);

/** This till for a change of a sale's payment method, under the id its sales carry. Undefined while its session is being read, and with no register at all. */
export function tillSession(register: Pick<Register, 'loading' | 'enabled' | 'session'> | null): TillSession | undefined {
  if (!register || register.loading) return undefined;
  const { enabled, session } = register;
  return { registerId: REGISTER_ID, ...(enabled && session && { session: { id: session.id, status: session.status } }) };
}

export function RegisterProvider({ children }: { children: ReactNode }) {
  const { session, cashiers } = useSession();
  const outbox = useOutbox();
  const orders = outbox.enabled ? outbox.orders : null;
  const collections = orders?.database.collections;
  const host = collections?.register_sessions ?? null;
  const storeKey = session ? ordersDatabaseName(session) : '';
  const [binding, setBinding] = useState<{ host: Host; id: string; name: string } | null>(null);
  const [device, setDevice] = useState<{ host: Host; id: string; name: string } | null>(null);
  // Kept with the database and catalogue it was read for, so after a store switch it reads as loading.
  const [listed, setListed] = useState<{ host: Host; catalogue: Catalogue | null; registers: RegisterInfo[]; state: 'ready' | 'unreachable' } | null>(null);
  const boundRegisterId = host && binding?.host === host ? binding.id : null;
  const registerName = host && binding?.host === host ? binding.name : null;
  const [setting, setSetting] = useRegisterSessionsSetting();
  const [tenderInProgress, setTenderInProgress] = useState(false);
  const liveSale = useRef<LiveSaleView | null>(null);
  const [, setLiveVersion] = useState(0);
  const bindLiveSale = useCallback((view: LiveSaleView | null) => {
    liveSale.current = view;
    setLiveVersion(v => v + 1);
  }, []);

  const [attempt, setAttempt] = useState(0);
  // The database whose first read failed: with no device register the list is never asked for.
  const [failedHost, setFailedHost] = useState<Host | null>(null);
  // An opening writes at the register it was pressed at and a decision moves the till, so on one database each waits for
  // the other. A turn that failed lets the next one run.
  const turns = useRef(new WeakMap<Host, Promise<unknown>>());
  const inTurn = <T,>(host: Host, run: () => Promise<T>): Promise<T> => {
    const turn = (turns.current.get(host) ?? Promise.resolve()).then(run, run);
    turns.current.set(host, turn);
    return turn;
  };
  const latestHost = useRef(host);
  latestHost.current = host;
  useEffect(() => {
    if (!host || !storeKey) return;
    void inTurn(host, async () => {
      const doc = await ensureRegister(host, REGISTER_ID);
      const stored = await readBoundRegister(host, storeKey);
      if (latestHost.current !== host) return;
      // The same object on a retry: a new one would ask for the list a second time.
      setDevice(current => current?.host === host ? current : { host, id: doc.id, name: doc.name });
      setBinding(stored && { host, ...stored });
    }).catch(() => { if (latestHost.current === host) setFailedHost(host); });
  }, [host, storeKey, attempt]);

  const catalogueValue = useCatalogue();
  const { catalogue } = catalogueValue;
  const listContext = useReportContext(catalogue?.connector, session);
  const own = host && device?.host === host ? device : null;
  // The device's own register serves a store that offers no list, and a till whose catalogue could not start.
  // Capabilities that could not be read are undefined, which is not "no registers": the store is asked for its list.
  const withoutRegisters = !!catalogue && (!catalogue.connector.listRegisters || (!!catalogue.capabilities && !catalogue.capabilities.register));
  const deviceOnly = catalogueValue === NO_CATALOGUE || catalogueValue.status === 'error' || withoutRegisters;
  const list = host && listed?.host === host && listed.catalogue === catalogue ? listed : null;
  const registers = list?.registers ?? NO_REGISTERS;
  const registerList = list?.state ?? (host && !own && failedHost === host ? 'unreachable' : 'loading');
  const requesting = useRef(false);
  // The refresh that runs; the list effect clears it, so an answer asked for before it is dropped.
  const refreshing = useRef<object | null>(null);
  // The registers read last from the store, per database: a switch goes by these, not by the render it was pressed in.
  const newest = useRef(new WeakMap<Host, RegisterInfo[]>());
  // The databases a session was seen in since the start: there the till keeps its register until the next start, as the
  // cashier may still be looking at the closure of the one they just closed.
  const sessionSeen = useRef(new WeakSet<Host>());
  useEffect(() => {
    refreshing.current = null;
    if (!host || !storeKey || !own || !collections || (!deviceOnly && !(catalogue && listContext))) return;
    let live = true;
    let wait: ReturnType<typeof setTimeout> | undefined;
    // A list that was read stays when a refresh of it fails.
    const unreachable = () => setListed(current => current?.host === host && current.catalogue === catalogue && current.state === 'ready'
      ? current : { host, catalogue, registers: [], state: 'unreachable' });
    requesting.current = true;
    void (async () => {
      try {
        let registers = NO_REGISTERS;
        if (!deviceOnly) {
          // The request itself goes on: a later answer is still used, unless a newer request took over.
          wait = setTimeout(() => { unreachable(); requesting.current = false; }, REGISTER_LIST_WAIT_MS);
          try { registers = await catalogue!.connector.listRegisters!(listContext!); } finally { clearTimeout(wait); }
        }
        if (!live) return;
        await inTurn(host, async () => {
          if (!live) return;
          const bound = await readBoundRegister(host, storeKey);
          const outside = deviceOnly ? null : await unfinishedOutside(host, collections.closures, storeKey, registers.map(register => register.id), bound?.id ?? null);
          if (!live) return;
          const outsideName = outside === bound?.id ? bound?.name : outside === own.id ? own.name : 'This till';
          const choice = bound && sessionSeen.current.has(host) ? 'keep' : chooseRegister({ bound, registers, unfinished: outside ? { id: outside, name: outsideName ?? 'This till' } : null });
          // Keeping nothing leaves the till without a register, so it takes its own.
          const bind = choice === 'keep' ? (bound ? null : { id: own.id, name: own.name }) : choice === 'choose' ? null : choice.bind;
          // The store's counters come along, so a day closed offline does not print a number the store has used, and the
          // running totals count the closures of other tills beside this till's own.
          const row = registers.find(register => register.id === (bind ?? bound)?.id);
          if (bind) {
            // The library refuses to bind a row in another currency; a till that is on one already only takes its new name.
            const info = row && row.currencyMismatch !== 'other'
              ? { ...bind, counters: await withOwnClosures(host, collections.closures, storeKey, row.id, row.counters), currencyMismatch: row.currencyMismatch } : bind;
            if (!live) return;
            await bindRegister(host, storeKey, info);
          } else if (choice === 'choose' && bound) await unbindRegister(host, storeKey);
          else if (row?.counters) {
            // The totals of a row whose currency is not known to be the till's are never taken.
            const { lastClosureNumber } = row.counters;
            try {
              await adoptStoreCounters(host, storeKey, row.id, [row.currencyMismatch ? { lastClosureNumber } : await withOwnClosures(host, collections.closures, storeKey, row.id, row.counters)]);
            } catch { /* The till goes on without them when they cannot be read or saved. */ }
          }
          const stored = bind ?? (choice === 'choose' ? null : bound);
          if (latestHost.current === host) setBinding(stored && { host, ...stored });
        });
        if (!live) return;
        newest.current.set(host, registers);
        setListed({ host, catalogue, registers, state: 'ready' });
      } catch {
        if (live) unreachable();
      } finally {
        if (live) requesting.current = false;
      }
    })();
    return () => { live = false; requesting.current = false; refreshing.current = null; clearTimeout(wait); };
  }, [host, storeKey, own, collections, deviceOnly, catalogue, listContext, attempt]);

  const retryRegisters = () => { if (registerList === 'unreachable' && !requesting.current) setAttempt(n => n + 1); };
  const refreshRegisters = () => {
    if (registerList !== 'ready' || deviceOnly || !host || !catalogue || !listContext || requesting.current || refreshing.current) return;
    const asked = {};
    refreshing.current = asked;
    void (async () => {
      try {
        const registers = await catalogue.connector.listRegisters!(listContext);
        if (refreshing.current !== asked) return;
        newest.current.set(host, registers);
        setListed({ host, catalogue, registers, state: 'ready' });
      } catch {
        // The list on screen stays; the next opening of the pane asks again.
      } finally {
        if (refreshing.current === asked) refreshing.current = null;
      }
    })();
  };
  const online = useIsOnline();
  const wasOnline = useRef(online);
  useEffect(() => {
    // Also while a request is pending: one that stalled as the connection dropped may never settle.
    if (online && !wasOnline.current && registerList !== 'ready') setAttempt(n => n + 1);
    wasOnline.current = online;
  }, [online]);

  const unbound = setting && outbox.enabled && host !== null && boundRegisterId === null;
  const saveFailed = () => { toast({ type: 'error', title: 'Could not save the register. Try again.' }); };
  const picking = useRef(new WeakSet<Host>());
  const pickRegister = (id: string) => {
    const picked = registers.find(register => register.id === id);
    if (!host || !collections || !unbound || !picked || picked.currencyMismatch === 'other' || picking.current.has(host)) return;
    picking.current.add(host);
    void inTurn(host, async () => {
      if (await readBoundRegister(host, storeKey)) return;
      await bindRegister(host, storeKey, { id: picked.id, name: picked.name, counters: await withOwnClosures(host, collections.closures, storeKey, picked.id, picked.counters), currencyMismatch: picked.currencyMismatch });
      if (latestHost.current === host) setBinding({ host, id: picked.id, name: picked.name });
    }).catch(saveFailed)
      .finally(() => { picking.current.delete(host); });
  };

  const switchRegister = async (id: string): Promise<boolean> => {
    const target = registers.find(register => register.id === id);
    if (!host || !collections || !boundRegisterId || !target || id === boundRegisterId || target.currencyMismatch === 'other' || picking.current.has(host)) return false;
    picking.current.add(host);
    try {
      return await inTurn(host, async () => {
        if ((await readBoundRegister(host, storeKey))?.id !== boundRegisterId) return false;
        // Read from the store: a session just opened may not be in the snapshot yet, and its drawer is never left behind.
        if (await unfinishedOutside(host, collections.closures, storeKey, [], boundRegisterId) === boundRegisterId) {
          toast({ type: 'error', title: closeBeforeSwitching(registerName) });
          return false;
        }
        // A refresh may have answered since the press.
        const found = newest.current.get(host)?.find(register => register.id === id);
        if (!found || found.currencyMismatch === 'other') {
          toast({ type: 'error', title: `${target.name} is no longer available. Choose another register.` });
          return false;
        }
        await bindRegister(host, storeKey, { id: found.id, name: found.name, counters: await withOwnClosures(host, collections.closures, storeKey, found.id, found.counters), currencyMismatch: found.currencyMismatch });
        if (latestHost.current === host) setBinding({ host, id: found.id, name: found.name });
        return true;
      });
    } catch {
      saveFailed();
      return false;
    } finally {
      picking.current.delete(host);
    }
  };

  const boundRegister = registers.find(register => register.id === boundRegisterId);
  const zone = useStoreZone();
  const closeTime = boundRegister?.expectedCloseTime;
  const enabled = setting && outbox.enabled && !!boundRegisterId;
  const user = session?.tokens.user;
  // A store without registers is not blind: a 1.10.x plugin has no such permission, so nobody could be granted the figure.
  // While the store cannot be read, a till on the device's own register counts as one there. A plugin known to have the
  // reports permission (`reports`) ends both: a 2.x store with its registers switched off can grant it.
  const storeUnread = catalogueValue.status === 'error' || (!!catalogue && !catalogue.capabilities);
  const blind = catalogueValue !== NO_CATALOGUE && !canViewExpectedCash(catalogueValue.cashier)
    && (catalogueValue.cashier?.reports === true || !(withoutRegisters || (storeUnread && !!own && boundRegisterId === own.id)));
  const hookResult = useRegisterSession({
    sessions: host, movements: collections?.cash_movements ?? null,
    closures: collections?.closures ?? null, orders, register: host, storeKey,
    drafts: collections?.drafts ?? null,
    liveSale: () => liveSale.current?.() ?? { takenLegs: [], saving: false },
    registerId: boundRegisterId, storeRegister: boundRegister, enabled,
    // Asked only for a register listed without totals. The closures are read after the store's answer: one written meanwhile counts.
    readStoreTotals: !deviceOnly && host && collections && listContext && catalogue?.connector.registerTotals
      ? async id => withOwnClosures(host, collections.closures, storeKey, id, await catalogue.connector.registerTotals!(listContext, id)) : undefined,
    // A device clock that is wrong dates the whole session wrong, so an opening asks the store's.
    readStoreClock: listContext && catalogue?.connector.storeClock ? () => catalogue.connector.storeClock!(listContext) : undefined,
    actor: { id: user ? String(user.id) : '', name: user?.displayName ?? '' },
    labels: {
      // The closure's `register_name`: v2 stamps the bound register's name.
      registerName: registerName ?? 'This till',
      resolveCashierName: id => cashierNameFor(deviceCashiers(session, cashiers), id),
    },
    // The business day a session opens with; an open one keeps its own.
    timezone: libraryZone(zone), softwareVersion: SOFTWARE_VERSION, tenderInProgress, blind,
    // The store's local time; the library reads it on the device's clock.
    expectedCloseTime: closeTime && deviceTime(closeTime, zone, new Date()),
  });
  if (host && hookResult.session) sessionSeen.current.add(host);
  const chooseAnotherRegister = () => {
    if (!host || !collections || !hookResult.registerRefused) return;
    void inTurn(host, async () => {
      if ((await readBoundRegister(host, storeKey))?.id !== boundRegisterId) return;
      // A session stored a moment ago may not be in the snapshot yet: its drawer is never left behind.
      if (await unfinishedOutside(host, collections.closures, storeKey, [], boundRegisterId) === boundRegisterId) return;
      await unbindRegister(host, storeKey);
      if (latestHost.current === host) setBinding(null);
    }).catch(saveFailed);
  };
  const openSession: typeof hookResult.actions.openSession = input => !host ? hookResult.actions.openSession(input) : inTurn(host, async () => {
    const stored = await readBoundRegister(host, storeKey);
    if ((stored?.id ?? null) !== boundRegisterId) throw new Error('The register has changed. Open it again.');
    return hookResult.actions.openSession(input);
  });
  const till = useRef<TillSession | undefined>(undefined);
  till.current = tillSession({ ...hookResult, enabled });
  const bindTill = outbox.enabled ? outbox.bindTill : undefined;
  useEffect(() => {
    bindTill?.(() => till.current);
    return () => bindTill?.(null);
  }, [bindTill]);
  const rethrow = (error: unknown): never => {
    if (error instanceof RegisterTenderInProgressError) {
      error.message = 'Finish the open sale or cancel its payment first.';
    }
    throw error;
  };
  const startCounting: typeof hookResult.actions.startCounting = () => hookResult.actions.startCounting().catch(rethrow);
  const closeSession: typeof hookResult.actions.closeSession = input => hookResult.actions.closeSession(input).catch(rethrow);
  // Sales carry the till id, the drawer the bound register's: cash this till took with no session is the bound register's own.
  const ownCash = <T extends { noSessionRegisterId?: string }>(input: T): T =>
    boundRegisterId && input.noSessionRegisterId === REGISTER_ID ? { ...input, noSessionRegisterId: boundRegisterId } : input;
  const noSessionCash: typeof hookResult.actions.noSessionCash = input => hookResult.actions.noSessionCash(ownCash(input));
  const returnEarlierCash: typeof hookResult.actions.returnEarlierCash = input => hookResult.actions.returnEarlierCash(ownCash(input));
  return <RegisterContext.Provider value={{
    ...hookResult, actions: { ...hookResult.actions, openSession, startCounting, closeSession, noSessionCash, returnEarlierCash }, enabled, boundRegisterId, registerName, bindLiveSale, setTenderInProgress, setting, setSetting,
    registers, registerList, unbound, pickRegister, chooseAnotherRegister, switchRegister, retryRegisters, refreshRegisters, deviceRegisterId: own?.id ?? null,
    configuredFloatMinor: boundRegister?.defaultFloatMinor ?? null,
  }}>{children}</RegisterContext.Provider>;
}

export function useRegister(): Register {
  return useContext(RegisterContext)!;
}
