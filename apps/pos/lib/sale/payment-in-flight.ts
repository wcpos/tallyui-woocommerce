import { useSyncExternalStore } from 'react';

// v2's usePaymentInFlight (user-sheet.tsx:572), app-wide: an area's avatar sheet holds during the till's payment.
// One tab, one database (single instance), so a module-level state is enough.
const payers = new Set<object>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const inFlight = () => payers.size > 0;

/** In flight until every owner that set it on has set it off, so a screen that goes never clears another screen's payment. */
export function setPaymentInFlight(owner: object, on: boolean): void {
  const before = payers.size;
  if (on) payers.add(owner);
  else payers.delete(owner);
  if (payers.size !== before) listeners.forEach(listener => listener());
}

export function usePaymentInFlight(): boolean {
  return useSyncExternalStore(subscribe, inFlight, () => false);
}
