import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { Text } from '@tallyui/components';
import { minorUnitDigits, moneyFromMajor } from '@tallyui/core';
import { useFormatStoreMoney, type FormatStoreMoney } from '../lib/money/store-money';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { libraryZone } from '../lib/time/store-zone';
import { buildClosureDocument, buildXReportDocument, type Closure, type ClosureContext, type RegisterSession, type labelKeys } from '@tallyui/pos';

const labels: Record<keyof typeof labelKeys, string> = {
  cash_rounding: 'Rounding',
  x_report: 'X report', closure: 'Closure', opened: 'Opened', closed: 'Closed', approver: 'Approver',
  opening_float: 'Opening float', expected: 'Expected', counted: 'Counted', variance: 'Variance',
  tenders: 'Tenders', tender: 'Tender', cash_movements: 'Cash movements', time: 'Time', type: 'Type',
  amount: 'Amount', reason: 'Reason', sales: 'Sales', period_sales: 'Period sales', period_refunds: 'Period refunds',
  transactions: 'Transactions', refunds: 'Refunds', payment_method: 'Payment method', cashiers: 'Cashiers',
  late_refund: 'Late refund', refund_tax_unassigned: 'Refund tax, no recorded rate',
  late_refund_paid_before: 'Late refund, paid out before this session',
  late_refund_no_cash: 'Late refund, no cash',
  held_cash_not_in_sales: 'Held at opening, not in these sales',
  held_out_sale: 'Sale held out of this close',
  variance_note: 'Difference note',
  discarded_parked_sale: 'Discarded parked sale',
  discarded_unreadable: 'Recorded at park, payments unreadable',
  discarded_cash_given_back: 'Cash given back',
  discarded_cash_kept: 'Cash kept in the drawer',
  outside_session_cash: 'Cash taken outside a session',
  outside_session_payment: 'Payment taken outside a session',
  outside_session_counted: 'Counted in this session',
  outside_session_not_counted: 'Not counted in this session',
  outside_session_discarded: 'The sale was discarded',
  outside_session_in_sales: 'In the sales total',
  tender_corrections: 'Payment methods changed',
  tender_corrections_unconfirmed: 'Payment changes not confirmed',
  tender_corrections_unconfirmed_note: 'These amounts are counted under the old method. Your store may count them under the new one.',
  tender_correction_sale: 'Sale',
  cards_to_check: 'Card payments to check', terminal_refunds_owed: 'Refunds owed',
  late_card_payments: 'Card payments decided after their session closed',
  late_card_confirmed: 'Confirmed',
  late_card_not_taken: 'Not taken',
  late_card_hold_open: 'Not taken, hold still open',
  late_card_in: 'Added',
  late_card_out: 'Taken off',
  late_card_net: 'Net change',
  tax_rates: 'Tax rates', tax_rate: 'Tax rate', net: 'Net', tax: 'Tax', gross: 'Gross',
  perpetual_totals: 'Perpetual totals', perpetual_sales: 'Perpetual sales', perpetual_refunds: 'Perpetual refunds',
  unsynced_sales: 'Unsynced sales', short: 'Short', over: 'Over', exact: 'Exact', voided: 'Voided',
  paid_in: 'Paid in', paid_out: 'Paid out', no_sale: 'No sale', void: 'Void', copy: 'Copy',
};

/** The store-format formatter a component binds with useFormatStoreMoney(). */
type FormatMoney = FormatStoreMoney;

/**
 * The local closure/X-report document context: the store's zone (the device's without one), the store's currency, the English labels, and the
 * report's major-unit amounts in the store's money format through the component's bound formatter.
 */
export function closureContext(storeName: string, currency: string, locale: string, formatMoney: FormatMoney, expected?: Record<string, number>, zone?: string): ClosureContext {
  const exponent = minorUnitDigits(currency);
  const tag = locale.replaceAll('_', '-');
  const money = (value: string): string => {
    const amount = moneyFromMajor(value, currency);
    return (amount && formatMoney(amount, tag)) ?? value;
  };
  const ctx: ClosureContext = {
    store: { name: storeName }, currency, exponent, locale: tag, timezone: libraryZone(zone), expected,
    printedAt: new Date().toISOString(), formatMoney: value => value === '' ? '' : money(value), i18n: labels,
  };
  return ctx;
}

export function ClosurePrint({ kind, closure, expected, storeName, currency, locale = 'en-US', copy, registerName, resolveCashierName, preview }: {
  storeName: string; currency: string; locale?: string; copy?: boolean; preview?: boolean;
  registerName?: string; resolveCashierName?: (id: string) => string;
} & ({ kind?: 'z'; closure: Closure; expected?: never } | { kind: 'x'; closure: RegisterSession; expected: Record<string, number> })) {
  const formatMoney = useFormatStoreMoney();
  useEffect(() => {
    if (preview || Platform.OS !== 'web' || typeof document === 'undefined') return;
    const style = document.createElement('style');
    // The root PortalHost puts the report beside the application and dialog overlays.
    style.textContent = '@media print { [data-print="hide"], :has(> [data-print="closure"]) > :not([data-print="closure"]) { display: none !important } [data-print="closure"] { display: flex !important } }';
    document.head.appendChild(style);
    return () => style.remove();
  }, [preview]);
  const ctx = closureContext(storeName, currency, locale, formatMoney, expected, useStoreZone());
  const { closure: report, store, register, order, i18n } = kind === 'x' ? buildXReportDocument(closure, ctx) : buildClosureDocument(closure, ctx);
  const { breakdowns } = report;
  const openedBy = kind === 'x' ? closure.opened_by : report.opened_by;
  return (
    <View testID={preview ? 'closure-preview-document' : 'closure-print-document'} className="gap-2 p-4"
      dataSet={preview ? undefined : { print: 'closure' }} style={preview ? undefined : { display: 'none' }}>
      <Text accessibilityRole="header">{`${String(store.name)} — ${kind === 'x' ? i18n.x_report : `${i18n.closure} #${closure.number}`}`}</Text>
      {copy && <Text>{i18n.copy}</Text>}
      <Text>{`Register: ${String(register.name || registerName || register.id)}`}</Text>
      <Text>{`${i18n.opened}: ${report.opened_at.datetime} ${String(breakdowns.labels.opened_by_name || (openedBy ? resolveCashierName?.(String(openedBy)) ?? openedBy : ''))}`}</Text>
      {report.closed_at.datetime && <Text>{`${i18n.closed}: ${report.closed_at.datetime} ${String(breakdowns.labels.closed_by_name || (closure.closed_by ? resolveCashierName?.(closure.closed_by) ?? closure.closed_by : ''))}`}</Text>}
      {breakdowns.labels.approved_by_name != null && breakdowns.labels.approved_by_name !== '' && <Text>{`${i18n.approver}: ${String(breakdowns.labels.approved_by_name)}`}</Text>}
      <Text>{`Printed: ${order.printed.datetime}`}</Text>
      <Text>{i18n.opening_float}</Text>
      {(['expected', 'counted', 'variance'] as const).filter(key => breakdowns.opening_float[`${key}_display`] != null && breakdowns.opening_float[`${key}_display`] !== '').map(key => (
        <Text key={key}>{`${i18n[key]}: ${breakdowns.opening_float[`${key}_display`]}`}</Text>
      ))}
      <Text>{i18n.cash_movements}</Text>
      {breakdowns.movements.map(movement => (
        <Text key={movement.id}>{`• ${movement.created_at.datetime} — ${movement.type_label}: ${movement.amount_display} — ${movement.reason}${movement.voided ? ` (${i18n.voided})` : ''}`}</Text>
      ))}
      <Text>{i18n.tenders}</Text>
      {'till_expected' in report && Object.entries(report.till_expected).map(([tender, amount]) => (
        <Text key={tender}>{`Till expected (${tender}): ${ctx.formatMoney(amount)}`}</Text>
      ))}
      {report.tenders.map(tender => (
        <View key={tender.name}>
          <Text>{String(tender.label)}</Text>
          {(['expected', 'counted', 'variance'] as const).filter(key => tender[`${key}_display`] != null && tender[`${key}_display`] !== '').map(key => (
            <Text key={key}>{`${i18n[key]}: ${tender[`${key}_display`]}`}</Text>
          ))}
        </View>
      ))}
      {/* Information only: a counted payment is in the tenders above already. */}
      {'taken_outside_session' in report && report.taken_outside_session?.map(row => (
        <View key={row.payment_id}>
          <Text>{`${row.name}: ${row.amount_display}`}</Text>
          <Text>{`${row.method_name} — ${row.taken_at.datetime} — ${row.note}`}</Text>
        </View>
      ))}
      {report.has_sales && <View>
        <Text>{i18n.sales}</Text>
        <Text>{`${i18n.period_sales}: ${report.period_sales_total_display}`}</Text>
        <Text>{`${i18n.period_refunds}: ${report.period_refunds_total_display}`}</Text>
        {'transaction_count' in breakdowns && breakdowns.transaction_count != null && breakdowns.transaction_count !== '' && <Text>{`${i18n.transactions}: ${String(breakdowns.transaction_count)}`}</Text>}
        {'refund_count' in breakdowns && breakdowns.refund_count != null && breakdowns.refund_count !== '' && <Text>{`${i18n.refunds}: ${String(breakdowns.refund_count)}`}</Text>}
        {breakdowns.payment_methods.map((method, index) => <Text key={index}>{`${i18n.payment_method}: ${String(method.name)} — ${i18n.sales}: ${method.sales_display} — ${i18n.refunds}: ${method.refunds_display}`}</Text>)}
        {breakdowns.tax_rates.map((rate, index) => <Text key={index}>{`${i18n.tax_rate}: ${String(rate.name)} — ${i18n.net}: ${rate.net_display} — ${i18n.tax}: ${rate.tax_display} — ${i18n.gross}: ${rate.gross_display}`}</Text>)}
        {breakdowns.cashiers.length > 0 && <Text>{`${i18n.cashiers}: ${breakdowns.cashiers.map(cashier => String(cashier.name)).join(', ')}`}</Text>}
        {report.tax_rounding_note && <Text>{report.tax_rounding_note}</Text>}
      </View>}
      {report.has_perpetual && <View>
        <Text>{i18n.perpetual_totals}</Text>
        <Text>{`${i18n.perpetual_sales}: ${report.perpetual_sales_total_display}`}</Text>
        <Text>{`${i18n.perpetual_refunds}: ${report.perpetual_refunds_total_display}`}</Text>
      </View>}
      {'unsynced_count' in report && <Text>{`${i18n.unsynced_sales}: ${report.unsynced_count} — ${report.unsynced_total_display}`}</Text>}
    </View>
  );
}
