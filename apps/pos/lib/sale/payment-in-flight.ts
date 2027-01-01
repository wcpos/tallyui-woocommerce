import { useSyncExternalStore } from 'react';

// v2's usePaymentInFlight (user-sheet.tsx:498), app-wide: an area's avatar sheet holds during the till's payment.
// One tab, one database (single instance), so a module-level state is enough.
let payer: object | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const inFlight = () => payer !== null;

/** Only the owner that set it on sets it off, so a screen unmounting late never clears a newer screen's payment. */
export function setPaymentInFlight(owner: object, on: boolean): void {
  if (on) payer = owner;
  else if (payer === owner) payer = null;
  else return;
  listeners.forEach(listener => listener());
}

export function usePaymentInFlight(): boolean {
  return useSyncExternalStore(subscribe, inFlight, () => false);
}
