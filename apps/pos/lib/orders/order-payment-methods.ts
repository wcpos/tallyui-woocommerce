import type { PaymentKind, PaymentMethodDescriptor, StoreOrder } from '@tallyui/core';

const kinds: readonly PaymentKind[] = ['cash', 'card', 'stored_value', 'bank_transfer', 'other'];

export function orderPaymentOptions(methods: readonly PaymentMethodDescriptor[], orders: readonly Pick<StoreOrder, 'payments'>[]) {
  const store = new Map<string, { value: string; label: string; kind: PaymentKind }>();
  for (const { id, title, kind } of methods) {
    if (!id || store.has(id)) continue;
    store.set(id, { value: id, label: title || id, kind: kinds.find(k => k === kind) ?? 'other' });
  }

  const titles = new Map<string, string | undefined>();
  for (const { payments } of orders) {
    for (const { method, title } of payments) {
      if (method && !store.has(method) && !titles.get(method)) titles.set(method, title);
    }
  }
  const other = Array.from(titles, ([value, title]) => ({ value, label: title || value, kind: 'other' as const }));
  other.sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
  return [...store.values(), ...other];
}
