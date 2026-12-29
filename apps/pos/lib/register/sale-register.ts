import { useEffect, useMemo, useState } from 'react';
import type { RegisterInfo } from '@tallyui/core';
import type { Closure, PosOrder, RegisterSession } from '@tallyui/pos';
import { useOutbox } from '../sale/outbox-context';
import { useRegister } from './register-context';

/** What this till knows of the registers its sales were made at. */
export interface RegisterFacts {
  sessions: readonly Pick<RegisterSession, 'id' | 'register_id'>[];
  closures: readonly Pick<Closure, 'session_id' | 'register_id' | 'breakdowns'>[];
  /** The store's list, and whether it was read. */
  registers: readonly Pick<RegisterInfo, 'id' | 'name'>[];
  registerList: 'loading' | 'ready' | 'unreachable';
  boundRegisterId: string | null;
  registerName: string | null;
}
export interface SaleRegister { id: string; name: string | null }
type SaleSession = Pick<PosOrder, 'sessionId' | 'lateSessionId'>;

const sessionOf = (sale: SaleSession) => sale.sessionId ?? sale.lateSessionId;

/** This app's word for "no name": register-context.tsx binds a register it cannot name under it, and a close stamps it. */
const NO_NAME = 'This till';

/** A known register's name: the one stamped on `closure`, else the store's, else the bound one's own. Never another's. */
export function namedRegister(facts: RegisterFacts, id: string, closure?: Pick<Closure, 'breakdowns'>): SaleRegister {
  const stamped = String(closure?.breakdowns.register_name ?? '');
  const name = (stamped !== NO_NAME && stamped) || facts.registers.find(register => register.id === id)?.name
    || (id === facts.boundRegisterId ? facts.registerName : null);
  return { id, name: name || null };
}

/** The register a sale was made at, found through its session: its own `registerId` is not the drawer's. Null when unknown. */
export function saleRegister(facts: RegisterFacts, sale: SaleSession): SaleRegister | null {
  const sessionId = sessionOf(sale);
  if (sessionId) {
    const closure = facts.closures.find(row => row.session_id === sessionId);
    const id = facts.sessions.find(row => row.id === sessionId)?.register_id ?? closure?.register_id;
    return id ? namedRegister(facts, id, closure) : null;
  }
  // Without a session it is the bound register's only at a store with no registers to choose from. In a list, even of the
  // bound one alone, the sale's register may have been removed from the store since, and no row here would remember it.
  const { boundRegisterId: bound } = facts;
  const only = facts.registerList === 'ready' && facts.registers.length === 0
    && [...facts.sessions, ...facts.closures].every(row => row.register_id === bound);
  return bound && only ? namedRegister(facts, bound) : null;
}

/** The name of the one register all of `found` are; null for two registers, an unknown one or no name. */
export function oneRegisterName(facts: RegisterFacts, found: readonly (SaleRegister | null)[]): string | null {
  const first = found[0];
  if (!first || found.some(register => register?.id !== first.id)) return null;
  const names = new Set(found.flatMap(register => register?.name ?? []));
  // Renamed between two closes: the name it has now.
  return names.size > 1 ? namedRegister(facts, first.id).name : [...names][0] ?? null;
}

/** `oneRegisterName` over sales, looking each session up once. */
export function salesRegisterName(facts: RegisterFacts, sales: readonly SaleSession[]): string | null {
  const bySession = new Map(sales.map(sale => [sessionOf(sale), sale]));
  return oneRegisterName(facts, [...bySession.values()].map(sale => saleRegister(facts, sale)));
}

/** The facts from this till's database; null until its sessions and closures were read, and without an order store. */
export function useRegisterFacts(): RegisterFacts | null {
  const register = useRegister() as ReturnType<typeof useRegister> | null;
  const outbox = useOutbox();
  const database = outbox.enabled ? outbox.orders?.database : undefined;
  const [read, setRead] = useState<{ database: typeof database } & Pick<RegisterFacts, 'sessions' | 'closures'>>();
  useEffect(() => {
    if (!database) return;
    let sessions: RegisterFacts['sessions'] | undefined, closures: RegisterFacts['closures'] | undefined;
    const share = () => { if (sessions && closures) setRead({ database, sessions, closures }); };
    const { register_sessions, closures: closed } = database.collections;
    const subscriptions = [
      register_sessions.find().$.subscribe(docs => { sessions = docs.map(doc => doc.toMutableJSON()); share(); }),
      closed.find().$.subscribe(docs => { closures = docs.map(doc => doc.toMutableJSON()); share(); }),
    ];
    return () => subscriptions.forEach(subscription => subscription.unsubscribe());
  }, [database]);
  const registers = register?.registers, registerList = register?.registerList ?? 'loading';
  const boundRegisterId = register?.boundRegisterId ?? null, registerName = register?.registerName ?? null;
  return useMemo(() => read && read.database === database
    ? { sessions: read.sessions, closures: read.closures, registers: registers ?? [], registerList, boundRegisterId, registerName }
    : null, [read, database, registers, registerList, boundRegisterId, registerName]);
}
