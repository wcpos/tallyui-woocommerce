import { useEffect, useRef, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, IconButton, Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow, Text, XIcon } from '@tallyui/components';
import { useIsWide } from '../lib/layout/wide';
import type { SalesTable as SalesTableData } from '../lib/reports/sales-tables';
import { ChevronLeftIcon } from './icons';
import { ListErrorBoundary } from './inline-error-boundary';
import { PHONE_PAGE, RIGHT_SHEET_XL } from './sheet';

/** The Orders table's tick boxes (v2 reports/panels/orders-panel.tsx): unticked rows are left out of every figure. */
export type TableTicks = { leftOut: ReadonlySet<string>; onInclude(keys: string[], included: boolean): void };
/** TallyUI's table cells are flex-1; the tick column keeps only the box's width so the order reference does not wrap. */
const TICK_COLUMN = 'w-12 flex-none pr-0';

/** v2 reports/panels/panel.tsx:196-203 on a phone: Breadcrumb "Sales > {title}", whose Sales (reports.sales) closes the
 *  panel. Drawn as v2's phone Breadcrumb (components/src/breadcrumb/index.tsx): the parent as a back control with
 *  chevronLeft, then the place in semibold; the back control takes focus once, on mount, without scrolling. */
function PanelCrumb({ title, onBack }: { title: string; onBack(): void }) {
  const backRef = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS === 'web') (backRef.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  }, []);
  return <View testID="detail-panel-crumb" className="min-h-11 flex-row flex-wrap items-center gap-1 pr-2">
    <Pressable ref={backRef} role="button" testID="detail-panel-back" accessibilityLabel="Sales" onPress={onBack}
      className="min-h-11 max-w-full justify-center">
      <View className="flex-row items-center gap-1 rounded-md px-2 py-1 web:hover:bg-muted active:bg-muted">
        <ChevronLeftIcon size={16} className="text-foreground" />
        <Text className="shrink font-medium text-foreground">Sales</Text>
      </View>
    </Pressable>
    <DialogTitle testID="detail-panel-crumb-here" className="shrink px-1 text-base leading-normal font-semibold text-foreground">{title}</DialogTitle>
  </View>;
}

export function SalesTable({ table, scope, ticks, filters, onClose, onExport, onPrint }: {
  table: SalesTableData; scope: string; ticks?: TableTicks; onClose: () => void; onExport?: () => void; onPrint?: () => void;
  /** v2 panel.tsx:207-226 `detail-panel-filters`: the Products panel's chip row under the scope line. */
  filters?: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const wide = useIsWide();
  const phone = !wide;
  // v2's checklist paints no Counted column: the tick box says it. Print and CSV keep the column.
  const paint = (cells: string[]) => ticks ? cells.slice(0, -1) : cells;
  const leftOut = ticks ? table.rows.filter(row => ticks.leftOut.has(row.key)).length : 0;
  const dim = (key: string) => ticks?.leftOut.has(key) ? 'opacity-50' : undefined;
  const tick = (row: SalesTableData['rows'][number]) => ticks &&
    <Checkbox testID={`orders-panel-tick-${row.key}`} accessibilityLabel={`Include order ${row.cells[0].replace(/^#/, '')}`}
      checked={!ticks.leftOut.has(row.key)} onCheckedChange={checked => ticks.onInclude([row.key], checked)} />;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      {/* v2 report-panel.tsx:21-33: a right-side sheet in a window (dialog/index.tsx `right`, with its close at
          right-1 top-1), `xl` (560 px) since every panel is wide (panels/panel.tsx:277 and :305, the Orders head has
          five columns); the full page on a phone. */}
      <DialogContent testID="sales-table" className={wide ? RIGHT_SHEET_XL : PHONE_PAGE}>
        {/* The contents are drawn at the root PortalHost, outside the page's own boundaries. */}
        <ListErrorBoundary onDismiss={onClose}>
        <DialogHeader className="pl-4 pr-11">
          {phone ? <PanelCrumb title={table.title} onBack={onClose} /> : <DialogTitle>{table.title}</DialogTitle>}
          <Text testID="sales-table-scope">{scope}</Text>
          {filters && <View testID="detail-panel-filters" className="flex-row flex-wrap gap-2">{filters}</View>}
        </DialogHeader>
        {wide && <View className="absolute right-1 top-1"><IconButton variant="ghost" className="h-11 w-11" testID="sales-table-x" accessibilityLabel="Close" onPress={onClose}><XIcon size={18} /></IconButton></View>}
        <ScrollView testID="sales-table-body" className="min-h-0 flex-1" contentContainerClassName="px-4">
          {/* v2 orders-panel.tsx:37-58: the tick-all row, "All orders", and how many are left out. */}
          {ticks && <View testID="orders-panel-tick-all-row" className="min-h-12 flex-row items-center gap-3 border-b border-border py-2">
            <Checkbox testID="orders-panel-tick-all" accessibilityLabel="Toggle selection" disabled={table.rows.length === 0}
              checked={table.rows.length > 0 && leftOut === 0} onCheckedChange={() => ticks.onInclude(table.rows.map(row => row.key), leftOut > 0)} />
            <Text className="flex-1 font-semibold">All orders</Text>
            {leftOut > 0 && <Text testID="orders-panel-left-out" className="text-muted-foreground">{`${leftOut} left out`}</Text>}
          </View>}
          {width < 600 ? <>
            {table.rows.length === 0 ? <Text>{table.empty}</Text> : table.rows.map(row =>
              <View key={row.key} testID={`sales-table-row-${row.key}`} className={`gap-2 border-b border-border py-3 ${dim(row.key) ?? ''}`}>
                <View className="flex-row items-center gap-3">
                  {tick(row)}
                  <Text className="font-semibold">{row.cells[0]}</Text>
                </View>
                {paint(row.cells).slice(1).map((cell, index) =>
                  <View key={index} className="flex-row justify-between gap-3">
                    <Text className="text-muted-foreground">{table.head[index + 1]}</Text>
                    <Text className="min-w-0 shrink text-right tabular-nums">{cell}</Text>
                  </View>)}
              </View>)}
            <View testID="sales-table-total" className="gap-2 pt-3">
              <Text className="font-semibold">{table.total[0]}</Text>
              {paint(table.total).slice(1).map((cell, index) => cell ?
                <View key={index} className="flex-row justify-between gap-3">
                  <Text className="text-muted-foreground">{table.head[index + 1]}</Text>
                  <Text className="min-w-0 shrink text-right font-semibold tabular-nums">{cell}</Text>
                </View> : null)}
            </View>
          </> : <Table>
            <TableHeader>
              <TableRow>
                {ticks && <TableHead className={TICK_COLUMN} />}
                {paint(table.head).map((heading, index) => <TableHead key={index}>
                  <Text className={table.align[index] === 'right' ? 'text-right' : undefined}>{heading}</Text>
                </TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.rows.length === 0 ? <Text>{table.empty}</Text> : table.rows.map(row =>
                <TableRow key={row.key} testID={`sales-table-row-${row.key}`} className={dim(row.key)}>
                  {ticks && <TableCell className={TICK_COLUMN}>{tick(row)}</TableCell>}
                  {paint(row.cells).map((cell, index) => <TableCell key={index}>
                    <Text className={table.align[index] === 'right' ? 'text-right tabular-nums' : undefined}>{cell}</Text>
                  </TableCell>)}
                </TableRow>)}
            </TableBody>
            <TableFooter>
              <TableRow testID="sales-table-total">
                {ticks && <TableCell className={TICK_COLUMN} />}
                {paint(table.total).map((cell, index) => <TableCell key={index}>
                  <Text className={table.align[index] === 'right' ? 'text-right tabular-nums' : undefined}>{cell}</Text>
                </TableCell>)}
              </TableRow>
            </TableFooter>
          </Table>}
        </ScrollView>
        <Text testID="sales-table-status" className="px-4">{table.status}</Text>
        {table.basis && <Text testID="sales-table-basis" className="px-4 text-sm text-muted-foreground">{table.basis}</Text>}
        <DialogFooter testID="sales-table-footer" className="gap-2 border-t border-border px-4 pt-4">
          {onExport && <Button testID="sales-table-export" variant="outline" onPress={onExport}><Text>Export CSV</Text></Button>}
          {/* v2 reports/panels/panel.tsx:321: Print report beside Export CSV. v2 holds Print only while the store,
              data or templates load, never for an empty table, so it is never disabled here. */}
          {onPrint && <Button testID="detail-panel-print" variant="outline" onPress={onPrint}><Text>Print report</Text></Button>}
          <Button testID="sales-table-close" onPress={onClose}><Text>Close</Text></Button>
        </DialogFooter>
        </ListErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}
