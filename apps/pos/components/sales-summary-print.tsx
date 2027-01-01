import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { Text } from '@tallyui/components';
import { formatClosureDate } from '@tallyui/pos';
import { useStoreMoney } from '../lib/money/store-money';
import { useStoreNumbers } from '../lib/money/store-number';
import type { Period } from '../lib/reports/sales-room';
import { salesSummary } from '../lib/reports/sales-summary';

/** The Reports screen's printed sales summary (v2 `HeroPrint`), printed the way the closure reprint is. */
export function SalesSummaryPrint({ storeName, scope, date, period, money, cashierName, zone, locale = 'en-US', preview }: {
  zone?: string;
  storeName: string; scope: string; date: string; period: Period; money(minor: number): string; cashierName(ref: string): string; locale?: string; preview?: boolean;
}) {
  useEffect(() => {
    if (preview || Platform.OS !== 'web' || typeof document === 'undefined') return;
    const style = document.createElement('style');
    // The root PortalHost puts the summary beside the application and dialog overlays.
    style.textContent = '@media print { [data-print="hide"], :has(> [data-print="summary"]) > :not([data-print="summary"]) { display: none !important } [data-print="summary"] { display: flex !important } }';
    document.head.appendChild(style);
    return () => style.remove();
  }, [preview]);
  const printed = formatClosureDate(new Date().toISOString(), { timezone: zone ?? 'device', locale: locale.replaceAll('_', '-') }).datetime;
  const numbers = useStoreNumbers();
  const number = useStoreMoney() ? numbers.count : (n: number) => new Intl.NumberFormat(locale.replaceAll('_', '-')).format(n);
  const summary = salesSummary(period, { money, number, cashierName });
  // The preview's own ids: with the print mounted beside it, no id is on screen twice.
  const id = preview ? 'sales-summary-preview' : 'sales-summary';
  return (
    <View testID={`${id}-print`} className="gap-2 p-4"
      dataSet={preview ? undefined : { print: 'summary' }} style={preview ? undefined : { display: 'none' }}>
      <Text accessibilityRole="header">Sales summary</Text>
      <Text>{storeName}</Text>
      <Text testID={`${id}-scope`}>{scope}</Text>
      <Text>{date}</Text>
      <Text testID={`${id}-head`}>{summary.head.join(' — ')}</Text>
      {summary.groups.map(group => (
        <View key={group.key} testID={`${id}-group-${group.key}`}>
          <Text testID={`${id}-group-${group.key}-label`}>{group.label}</Text>
          {group.rows.map(row => (
            <Text key={row.key} testID={`${id}-${group.key}-row-${row.key}`}>{row.cells.filter(cell => cell !== '').join(' — ')}</Text>
          ))}
          {group.subtotal && <Text testID={`${id}-${group.key}-subtotal`}>{group.subtotal.cells.filter(cell => cell !== '').join(' — ')}</Text>}
        </View>
      ))}
      <Text testID={`${id}-total`}>{summary.total.cells.filter(cell => cell !== '').join(' — ')}</Text>
      {summary.note && <Text testID={`${id}-note`}>{summary.note}</Text>}
      <Text>{`Printed: ${printed}`}</Text>
    </View>
  );
}
