export function paidMark(
  { paidMinor, balanceDueMinor }: { paidMinor?: number; balanceDueMinor?: number },
  money: (minor: number) => string,
): { label: string; variant: 'info' | 'ok' } | null {
  if (paidMinor === undefined || !Number.isInteger(paidMinor) || paidMinor <= 0) return null;
  if (balanceDueMinor === undefined || !Number.isInteger(balanceDueMinor) || balanceDueMinor < 0) return null;
  return balanceDueMinor === 0
    ? { label: 'Paid in full', variant: 'ok' }
    : { label: `Partly paid · ${money(balanceDueMinor)} due`, variant: 'info' };
}
