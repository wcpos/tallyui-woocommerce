import type { Money } from '@tallyui/core';
import { emailOrderId } from '../receipts/receipt-emails';
import { formatPrintedAt } from '../receipts/use-receipt-printed-at';
import { zoneParts } from '../time/store-zone';
import type { StoredRow } from './unopened-list';

export type ListKind = 'parked' | 'emails';
export interface StoredFormat { money(money: Money): string | undefined; currency: string; zone?: string }
/** What one stored row shows, on the page and in the file. */
export interface StoredEntry { id: string; title: string; details: string[] }

// Rows of older versions can lack any field, and a damaged one can hold anything in it: nothing here trusts a type.
const text = (value: unknown) => typeof value === 'string' && value.trim() !== '' ? value : undefined;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const field = (value: unknown, key: string) => (value as Record<string, unknown> | null | undefined)?.[key];

export const countOf = (kind: ListKind, count: number) =>
  `${count} ${kind === 'parked' ? 'parked sale' : 'receipt email'}${count === 1 ? '' : 's'}`;

// The receipts' format: it has the year and never says "Today", since the file is read on another day.
function parkedTime(value: unknown, zone?: string): string {
  const at = new Date(text(value) ?? NaN);
  return Number.isNaN(at.getTime()) ? 'time not readable' : formatPrintedAt(at, zone);
}

function total(row: StoredRow, { money, currency }: StoredFormat): string {
  const amount = number(row.totalMinor);
  // A stored currency that is no currency can make the formatter throw.
  try { return (amount !== undefined && money({ amount, currency: text(row.currency) ?? currency })) || 'total not readable'; }
  catch { return 'total not readable'; }
}

function line(value: unknown): string {
  const quantity = number(field(value, 'quantity'));
  return `${quantity === undefined ? '' : `${quantity} × `}${text(field(value, 'name')) ?? 'Unnamed item'}`;
}

export function storedEntry(kind: ListKind, row: StoredRow, format: StoredFormat): StoredEntry {
  if (kind === 'emails') {
    const storeOrder = text(row.storeOrderId);
    return { id: row.id, title: text(row.email) ?? 'address not readable', details: [
      storeOrder ? `#${storeOrder}` : `order ${emailOrderId(row.id)}`,
      row.status === 'sent' || row.status === 'failed' ? row.status : 'waiting',
    ] };
  }
  const note = text(row.note);
  return { id: row.id, title: text(field(row.customer, 'name')) ?? 'Guest', details: [
    parkedTime(row.parkedAt, format.zone),
    ...(Array.isArray(row.lines) ? row.lines.map(line) : ['no lines readable']),
    total(row, format),
    ...(note ? [`Note: ${note}`] : []),
  ] };
}

/** The file of a list: what the page shows, then every stored value. */
export function listFile(kind: ListKind, rows: StoredRow[], now: Date, format: StoredFormat): { name: string; text: string } {
  const entries = rows.map(row => storedEntry(kind, row, format)).map(({ title, details }) => [title, ...details].join('\n  '));
  return {
    name: `${kind === 'parked' ? 'parked-sales' : 'receipt-emails'}-${zoneParts(now, format.zone).key}.txt`,
    text: `${[`${countOf(kind, rows.length)} stored on this device`, ...entries,
      `Complete stored data:\n${JSON.stringify(rows, null, 2)}`].join('\n\n')}\n`,
  };
}
