import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { useCSSVariable } from 'uniwind';
import { Progress, Text } from '@tallyui/components';
import { useStoreNumbers } from '../lib/money/store-number';
import type { CategoryFigures, FigureGroup } from '../lib/reports/category-figures';
import type { ProductFigure } from '../lib/reports/product-figures';
import { cashierLabel, refundBasis, refundsNotCountedText } from '../lib/reports/sales-tables';
import { taxRowKey, type Period } from '../lib/reports/sales-room';
import { ListErrorBoundary } from './inline-error-boundary';
import type { ReportCashier } from './report-chips';

export type ReportTable = 'orders' | 'payments' | 'where-sold' | 'taxes' | 'products' | 'categories' | 'brands' | 'cashiers' | 'refunds';
type Money = (minor: number) => string;

/** v2 reports/cards/card.tsx: a named card whose head carries its figure, and opens its table when it can. `source` says whose sales it counts. */
export function ReportCard({ testID, name, figure, source, onOpen, children }: {
  testID: string; name: string; figure: string; source?: string; onOpen?: () => void; children?: ReactNode;
}) {
  const head = <>
    <Text className="min-w-0 flex-1 text-base text-muted-foreground">{name}</Text>
    <Text testID={`${testID}-figure`} className="font-semibold tabular-nums">{figure}</Text>
    {onOpen && <Text className="text-muted-foreground">›</Text>}
  </>;
  // v2 cards/card.tsx:25 `<Card padding="body">`: card/index.tsx:18 is `border-border bg-card rounded-lg border`, p-4.
  return (
    <View testID={testID} className="flex-1 gap-3 rounded-lg border border-border bg-card p-4">
      {onOpen
        ? <Pressable testID={`${testID}-open`} accessibilityRole="button" accessibilityLabel={name} onPress={onOpen}
          className="min-h-11 flex-row items-center justify-between gap-3 active:opacity-70">{head}</Pressable>
        : <View className="flex-row items-center justify-between gap-3">{head}</View>}
      {source && <Text testID={`${testID}-source`} numberOfLines={1} className="text-sm text-muted-foreground">{source}</Text>}
      {children}
    </View>
  );
}

/** v2 reports/cards/primitives.tsx StatGrid: three stats to a row. */
export function StatGrid({ items }: { items: { label: string; value: string; testID: string }[] }) {
  return (
    <View className="flex-row flex-wrap gap-y-3">
      {items.map(item => (
        <View key={item.testID} className="w-1/3 gap-1 pr-2">
          <Text className="text-sm text-muted-foreground">{item.label}</Text>
          <Text testID={item.testID} className="tabular-nums">{item.value}</Text>
        </View>
      ))}
    </View>
  );
}

export type DonutPart = { key: string; label: string; note?: string; value: number; valueText: string; shareText: string };

/** The store's numbers and the cards' two phrases in them; `shareText` is a share of the total: `62.5%`, `100.0%`. */
function useCardNumbers() {
  const numbers = useStoreNumbers();
  return { ...numbers,
    shareText: (value: number, total: number) => `${numbers.tenth(total ? value * 100 / total : 0)}%`,
    ordersNote: (count: number) => `${numbers.count(count)} ${count === 1 ? 'order' : 'orders'}` };
}
// r 46 with a 20 stroke leaves a 72-point hole for the centre figure and its label.
const CIRCUMFERENCE = 2 * Math.PI * 46;
/** Side by side from this measured width; stacked below it (v2 donut.tsx). */
const DONUT_ROW_MIN_WIDTH = 360;

/** v2 reports/cards/donut.tsx: a ring of up to five parts, the rest folded into Other, with a row per part. */
export function Donut({ testID, parts, centre, total, money }: {
  testID: string; parts: DonutPart[]; centre: { figure: string; label: string }; total: number; money: Money;
}) {
  // v2 donut.tsx:41-45: the ring takes the five chart colours (global.css --color-c1..c5, set per theme).
  const colors = useCSSVariable(['--color-c1', '--color-c2', '--color-c3', '--color-c4', '--color-c5']).map(value => value === undefined ? undefined : String(value));
  const [width, setWidth] = useState(0);
  const { shareText } = useCardNumbers();
  const other = parts.slice(5).reduce((sum, part) => sum + part.value, 0);
  const rows: DonutPart[] = parts.length > 5
    ? [...parts.slice(0, 5), { key: 'other', label: 'Other', value: other, valueText: money(other), shareText: shareText(other, total) }]
    : parts;
  return (
    <View testID={testID} onLayout={event => setWidth(event.nativeEvent.layout.width)}
      className={width < DONUT_ROW_MIN_WIDTH ? 'gap-3' : 'flex-row items-center gap-3'}>
      <View className="relative items-center justify-center self-center" style={{ width: 120, height: 120 }}>
        <Svg width={120} height={120} viewBox="0 0 120 120">
          {/* A transform attribute, not rotation/origin: those emit transform-origin on web. */}
          <G transform="rotate(-90 60 60)">
            {rows.map((part, index) => {
              // A part a refund took to zero or below draws no arc; its row still shows the amount.
              if (part.value <= 0) return null;
              const before = rows.slice(0, index).reduce((sum, row) => sum + Math.max(0, row.value), 0);
              return (
                <Circle key={part.key} testID={`${testID}-arc-${part.key}`} r={46} cx={60} cy={60} strokeWidth={20} fill="none"
                  stroke={colors[Math.min(index, 4)]}
                  strokeDasharray={[Math.max(2, CIRCUMFERENCE * (total ? part.value / total : 0) - 2), CIRCUMFERENCE]}
                  strokeDashoffset={total ? (-CIRCUMFERENCE * before) / total : 0} />
              );
            })}
          </G>
        </Svg>
        {/* Above the SVG: on web the ring otherwise paints over the text's edges. */}
        <View className="absolute inset-0 z-10 items-center justify-center">
          <Text testID={`${testID}-figure`} numberOfLines={1} className="text-sm font-semibold tabular-nums">{centre.figure}</Text>
          <Text numberOfLines={1} className="text-sm text-muted-foreground">{centre.label}</Text>
        </View>
      </View>
      <View className="flex-1 gap-2">
        {rows.map((part, index) => (
          <View key={part.key} testID={`${testID}-row-${part.key}`} className="flex-row items-center gap-2">
            <View className="size-2.5" style={{ backgroundColor: colors[Math.min(index, 4)] }} />
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1}>{part.label}</Text>
              {part.note && <Text className="text-sm text-muted-foreground">{part.note}</Text>}
            </View>
            <Text testID={`${testID}-row-${part.key}-value`} className="font-semibold tabular-nums">{part.valueText}</Text>
            <Text className="w-16 text-right text-muted-foreground">{part.shareText}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

type CardProps = { period: Period; money: Money; moneyWhole: Money };

/** v2 reports/cards/orders.tsx without the status bar: Tally's local orders carry no WooCommerce status. */
export function OrdersCard({ period, money, onOpen, allLeftOut }: Omit<CardProps, 'moneyWhole'> & { onOpen(): void; allLeftOut?: boolean }) {
  const numbers = useStoreNumbers();
  const stats = [
    ['average', 'Average order', money(period.averageMinor)],
    ['median', 'Median', money(period.medianMinor)],
    ['largest', 'Largest', period.largestMinor === null ? '—' : money(period.largestMinor)],
    ['items', 'Items Sold', numbers.count(period.items)],
    ['items-per-order', 'Items per order', numbers.tenth(period.count ? period.items / period.count : 0)],
    ['discounts', 'Discounts', money(period.discountMinor)],
  ];
  return (
    <ReportCard testID="card-orders" name="Orders" figure={numbers.count(period.count)} onOpen={onOpen}>
      {period.count === 0
        // v2 cards/orders.tsx:66-71: the period has orders but every one of them is unticked.
        ? <Text testID="card-orders-empty">{allLeftOut ? 'Every order is left out' : 'No orders in this period'}</Text>
        : <StatGrid items={stats.map(([id, label, value]) => ({ label, value, testID: `card-orders-${id}` }))} />}
    </ReportCard>
  );
}

/** v2 reports/cards/payments.tsx: the period's takings by method. */
export function PaymentsCard({ period, money, moneyWhole, onOpen }: CardProps & { onOpen(): void }) {
  const { shareText, ordersNote, ...numbers } = useCardNumbers();
  const ways = period.byMethod.length;
  return (
    <ReportCard testID="card-payments" name="Payments" figure={money(period.totalMinor)} onOpen={onOpen}>
      {ways === 0
        ? <Text testID="card-payments-empty">No payments in this period</Text>
        : <Donut testID="card-payments-donut" total={period.totalMinor} money={money}
          centre={{ figure: moneyWhole(period.totalMinor), label: `${numbers.count(ways)} ${ways === 1 ? 'way' : 'ways'}` }}
          parts={period.byMethod.map(row => ({
            key: row.method, label: row.label, value: row.totalMinor, valueText: money(row.totalMinor),
            shareText: shareText(row.totalMinor, period.totalMinor), note: ordersNote(row.count),
          }))} />}
      {period.splitCount > 0 && <Text>{`Split tenders: ${numbers.count(period.splitCount)}`}</Text>}
    </ReportCard>
  );
}

/** v2 reports/cards/where-sold.tsx opens the channels table: every Tally order is an in-store POS sale. */
export function WhereSoldCard({ period, money, moneyWhole, onOpen }: CardProps & { onOpen(): void }) {
  const { shareText, ordersNote } = useCardNumbers();
  return (
    <ReportCard testID="card-where-sold" name="Where sold" figure={money(period.totalMinor)} onOpen={onOpen}>
      {period.count === 0
        ? <Text testID="card-where-sold-empty">No sales in this period</Text>
        : <Donut testID="card-where-sold-donut" total={period.totalMinor} money={money}
          centre={{ figure: moneyWhole(period.totalMinor), label: '1 channel' }}
          parts={[{
            key: 'store', label: 'In store', value: period.totalMinor, valueText: money(period.totalMinor),
            shareText: shareText(period.totalMinor, period.totalMinor), note: ordersNote(period.count),
          }]} />}
    </ReportCard>
  );
}

const noSales = (source?: string) => source ? 'No sales on this till in this period' : 'No sales in this period';

/** v2 reports/cards/top-products.tsx: the four best sellers with their share of the period and units sold. */
export function TopProductsCard({ period, money, products, source, onOpen }: {
  period: Period; money: Money; products: readonly ProductFigure[]; source?: string; onOpen(): void;
}) {
  const { shareText, ...numbers } = useCardNumbers();
  return (
    <ReportCard testID="card-products" name="Top products" figure={numbers.count(period.items)} source={source} onOpen={onOpen}>
      {products.length === 0
        ? <Text testID="card-products-empty">{noSales(source)}</Text>
        : products.slice(0, 4).map((row, index) => {
          const share = period.totalMinor ? row.amountMinor / period.totalMinor : 0;
          return (
            <View key={row.key} testID={`card-products-row-${index}`} className="gap-1">
              <View className="flex-row justify-between gap-2">
                <Text numberOfLines={1} className="min-w-0 flex-1">{row.name || 'Unknown'}</Text>
                <Text className="font-semibold tabular-nums">{money(row.amountMinor)}</Text>
              </View>
              <Progress testID={`card-products-row-${index}-bar`} className="h-2 bg-muted"
                value={share > 0 ? Math.max(0.02, Math.min(1, share)) * 100 : 0} />
              <Text className="text-sm text-muted-foreground">{`${shareText(row.amountMinor, period.totalMinor)} · ${numbers.count(row.quantity)} sold`}</Text>
            </View>
          );
        })}
    </ReportCard>
  );
}

/** The Categories card's words, and v2 cards/brands.tsx's: the same card by brand. */
const GROUP_WORDS = { categories: { name: 'Categories', one: 'category', other: 'categories' }, brands: { name: 'Brands', one: 'brand', other: 'brands' } };
const realParts = ({ parts }: CategoryFigures) => parts.filter(row => !['unknown', 'uncategorised', 'nobrand'].includes(row.key)).length;

/** v2 reports/cards/categories.tsx: the period's gross by category, with units sold and missing local products. */
export function CategoriesCard({ period, money, moneyWhole, categories, group = 'categories', source, onOpen }: CardProps & {
  categories: CategoryFigures; group?: FigureGroup; source?: string; onOpen(): void;
}) {
  const { shareText, ...numbers } = useCardNumbers();
  const n = realParts(categories), { name, one, other } = GROUP_WORDS[group], id = `card-${group}`;
  return (
    <ReportCard testID={id} name={name} figure={money(period.totalMinor)} source={source} onOpen={onOpen}>
      {categories.parts.length === 0
        ? <Text testID={`${id}-empty`}>{noSales(source)}</Text>
        : <Donut testID={`${id}-donut`} total={period.totalMinor} money={money}
          centre={{ figure: moneyWhole(period.totalMinor), label: `${numbers.count(n)} ${n === 1 ? one : other}` }}
          parts={categories.parts.map(row => ({
            key: row.key, label: row.label, value: row.amountMinor, valueText: money(row.amountMinor),
            shareText: shareText(row.amountMinor, period.totalMinor), note: `${numbers.count(row.quantity)} sold`,
          }))} />}
      {categories.unknownLines > 0 && <Text testID={`${id}-unknown`} className="text-sm text-muted-foreground">
        {`${numbers.count(categories.unknownLines)} of ${numbers.count(categories.totalLines)} lines have no local product`}
      </Text>}
    </ReportCard>
  );
}

/** v2 reports/cards/cashiers.tsx: the period's takings by cashier. */
export function CashiersCard({ period, money, moneyWhole, cashiers, onOpen }: CardProps & {
  cashiers: readonly ReportCashier[]; onOpen(): void;
}) {
  const { shareText, ordersNote, ...numbers } = useCardNumbers();
  const n = period.byCashier.length;
  return (
    <ReportCard testID="card-cashiers" name="Cashiers" figure={numbers.count(period.byCashier.length)} onOpen={onOpen}>
      {period.byCashier.length === 0
        ? <Text testID="card-cashiers-empty">No sales in this period</Text>
        : <Donut testID="card-cashiers-donut" total={period.totalMinor} money={money}
          centre={{ figure: moneyWhole(period.totalMinor), label: `${numbers.count(n)} ${n === 1 ? 'cashier' : 'cashiers'}` }}
          parts={period.byCashier.map(row => ({
            key: row.cashierRef || 'unknown',
            label: cashierLabel(cashiers, row.cashierRef),
            value: row.totalMinor, valueText: money(row.totalMinor),
            shareText: shareText(row.totalMinor, period.totalMinor), note: ordersNote(row.count),
          }))} />}
    </ReportCard>
  );
}

// v2 cards/taxes.tsx:10: five shared hues, cycled, so a sixth rate takes the first hue again, never its neighbour's.
const TAX_COLORS = ['bg-c1', 'bg-c2', 'bg-c3', 'bg-c4', 'bg-c5'];

/** v2 reports/cards/taxes.tsx: tax collected, each rate's share and Net / Tax / Gross. */
export function TaxesCard({ period, money, onOpen }: Omit<CardProps, 'moneyWhole'> & { onOpen(): void }) {
  const basis = refundBasis(period);
  return (
    <ReportCard testID="card-taxes" name="Taxes" figure={money(period.taxMinor)} onOpen={onOpen}>
      <View testID="card-taxes-bar" className="h-2 w-full flex-row overflow-hidden rounded-md">
        {period.taxRates.some(row => row.taxMinor > 0)
          ? period.taxRates.map((row, index) => row.taxMinor > 0 &&
            <View key={taxRowKey(row)} testID={`card-taxes-bar-${taxRowKey(row)}`} className={TAX_COLORS[index % 5]} style={{ flex: row.taxMinor }} />)
          : <View className="bg-muted" style={{ flex: 1 }} />}
      </View>
      {period.taxRates.length > 0 && <View className="flex-row flex-wrap gap-x-4 gap-y-1">
        {period.taxRates.map((row, index) => (
          <View key={taxRowKey(row)} testID={`card-taxes-rate-${taxRowKey(row)}`} className="flex-row items-center gap-2">
            <View testID={`card-taxes-rate-${taxRowKey(row)}-swatch`} className={`size-2.5 ${TAX_COLORS[index % 5]}`} />
            <Text>{row.label}</Text>
            <Text className="font-semibold tabular-nums">{money(row.taxMinor)}</Text>
            {row.netMinor !== null && <Text className="text-sm text-muted-foreground">{`on ${money(row.netMinor)}`}</Text>}
          </View>
        ))}
      </View>}
      <StatGrid items={[
        { label: 'Net', value: money(period.totalMinor - period.taxMinor), testID: 'card-taxes-net' },
        { label: 'Tax', value: money(period.taxMinor), testID: 'card-taxes-tax' },
        { label: 'Gross', value: money(period.totalMinor), testID: 'card-taxes-gross' },
      ]} />
      {basis && <Text testID="card-taxes-basis" className="text-sm text-muted-foreground">{basis}</Text>}
    </ReportCard>
  );
}

/** v2 reports/cards/refunds.tsx: the money given back, the orders with a refund and the share of the sales kept. */
export function RefundsCard({ period, money, onOpen }: Omit<CardProps, 'moneyWhole'> & { onOpen(): void }) {
  const { shareText, ...numbers } = useCardNumbers();
  const { count, totalMinor, refundedMinor, refundedOrders, uncountedRefundedTotalMinor, uncountedRefundedOrders } = period;
  const { refundsUnknown, refundsNotCounted = 0, refundedOutside = 0 } = period;
  const basis = period.refundsByDay ? refundBasis(period) : "Counted on each order's day";
  if (refundsUnknown !== undefined) return (
    <ReportCard testID="card-refunds" name="Refunds" figure="—">
      <Text testID="card-refunds-unknown">{refundsUnknown}</Text>
    </ReportCard>
  );
  const orders = numbers.count(refundedOrders) + (refundedOutside > 0 ? '' : ` of ${numbers.count(count + uncountedRefundedOrders)}`);
  // v2 divides every refund by the counted sales alone. Here an uncounted order with a refund joins sales at
  // its full total. Where refunds have their own day, a refunded sale is already counted and is not added again.
  const sold = totalMinor + uncountedRefundedTotalMinor;
  const kept = sold - refundedMinor;
  return (
    <ReportCard testID="card-refunds" name="Refunds" figure={money(refundedMinor)} onOpen={onOpen}>
      {refundedMinor === 0 && refundedOrders === 0 ? <Text testID="card-refunds-none">No refunds in this period</Text> : <>
        <StatGrid items={[
          { label: 'Refunded', value: money(refundedMinor), testID: 'card-refunds-refunded' },
          { label: 'Orders', value: orders, testID: 'card-refunds-orders' },
          { label: 'Kept', value: sold === 0 ? '—' : shareText(kept, sold), testID: 'card-refunds-kept' },
        ]} />
        <View testID="card-refunds-bar" className="h-2 w-full flex-row overflow-hidden rounded-md">
          {kept > 0 && <View testID="card-refunds-bar-kept" className="bg-c1" style={{ flex: kept }} />}
          {refundedMinor > 0 && <View testID="card-refunds-bar-refunded" className="bg-destructive" style={{ flex: refundedMinor }} />}
        </View>
        <View className="flex-row flex-wrap gap-x-4 gap-y-1">
          <View testID="card-refunds-legend-kept" className="flex-row items-center gap-2">
            <View testID="card-refunds-legend-kept-swatch" className="size-2.5 bg-c1" />
            <Text>Kept</Text>
            <Text className="font-semibold tabular-nums">{money(kept)}</Text>
          </View>
          <View testID="card-refunds-legend-refunded" className="flex-row items-center gap-2">
            <View testID="card-refunds-legend-refunded-swatch" className="size-2.5 bg-destructive" />
            <Text>Refunded</Text>
            <Text className="font-semibold tabular-nums">{money(refundedMinor)}</Text>
          </View>
        </View>
        {basis && <Text testID="card-refunds-basis" className="text-sm text-muted-foreground">{basis}</Text>}
      </>}
      {refundsNotCounted > 0 && <Text testID="card-refunds-not-counted" className="text-sm text-muted-foreground">{
        refundsNotCountedText(refundsNotCounted, numbers)}</Text>}
    </ReportCard>
  );
}

// Three cards need about 330 points each for their stat grids plus two gaps; two need 290 (v2 cards/index.tsx).
const THREE_COLUMNS_MIN_WIDTH = 1000;
const TWO_COLUMNS_MIN_WIDTH = 600;

/** v2 reports/cards/index.tsx PeriodSection: Orders, Payments, Where sold, Top products, Categories, Brands, Cashiers, Taxes and Refunds in columns that follow the measured width. */
export function ReportCards({ period, linePeriod, lineSource, money, moneyWhole, onOpenTable, cashiers = [], products = [],
  categories = { parts: [], unknownLines: 0, totalLines: 0 }, brands, allLeftOut, refundsRead, resetKey }: CardProps & {
  /** The choices behind the figures: a new one tries a broken card again. */
  resetKey?: string;
  /** Refunds are known only from the store's orders: a till's own figures show no card rather than a false zero. */
  refundsRead?: boolean;
  /** The period the product, category and brand rows were counted from; defaults to period. The store's orders give no
   *  product figures, so beside the store's figures these rows still count this till's sales. */
  linePeriod?: Period;
  /** Whose sales linePeriod counts, named on those cards; given only when it is not the same as period's. */
  lineSource?: string;
  onOpenTable(table: ReportTable): void; cashiers?: readonly ReportCashier[]; products?: readonly ProductFigure[];
  categories?: CategoryFigures; allLeftOut?: boolean;
  /** v2 cards/index.tsx `branded`: the Brands card is drawn only when a sale of the period has a brand. */
  brands?: CategoryFigures;
}) {
  const [width, setWidth] = useState<number | null>(null);
  const columns = width === null ? 1 : width >= THREE_COLUMNS_MIN_WIDTH ? 3 : width >= TWO_COLUMNS_MIN_WIDTH ? 2 : 1;
  const cards = [
    <OrdersCard key="orders" period={period} money={money} allLeftOut={allLeftOut} onOpen={() => onOpenTable('orders')} />,
    <PaymentsCard key="payments" period={period} money={money} moneyWhole={moneyWhole} onOpen={() => onOpenTable('payments')} />,
    <WhereSoldCard key="where-sold" period={period} money={money} moneyWhole={moneyWhole} onOpen={() => onOpenTable('where-sold')} />,
    <TopProductsCard key="products" period={linePeriod ?? period} money={money} products={products} source={lineSource} onOpen={() => onOpenTable('products')} />,
    <CategoriesCard key="categories" period={linePeriod ?? period} money={money} moneyWhole={moneyWhole} categories={categories} source={lineSource} onOpen={() => onOpenTable('categories')} />,
    ...(brands && realParts(brands) > 0 ? [<CategoriesCard key="brands" group="brands" period={linePeriod ?? period} money={money} moneyWhole={moneyWhole} categories={brands} source={lineSource} onOpen={() => onOpenTable('brands')} />] : []),
    <CashiersCard key="cashiers" period={period} money={money} moneyWhole={moneyWhole} cashiers={cashiers} onOpen={() => onOpenTable('cashiers')} />,
    <TaxesCard key="taxes" period={period} money={money} onOpen={() => onOpenTable('taxes')} />,
    ...(refundsRead ? [<RefundsCard key="refunds" period={period} money={money} onOpen={() => onOpenTable('refunds')} />] : []),
  ];
  return (
    <View testID="reports-period-section" className="gap-4" onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {Array.from({ length: Math.ceil(cards.length / columns) }, (_, row) => (
        <View key={row} testID={`reports-period-row-${row}`} className="flex-row gap-4">
          {Array.from({ length: columns }, (_, cell) => {
            const card = cards[row * columns + cell];
            // Keyed by its card, so a bar goes with the card when the columns change.
            return <View key={cell} className="min-w-0 flex-1">
              {card && <ListErrorBoundary key={card.key} resetKey={resetKey}>{card}</ListErrorBoundary>}
            </View>;
          })}
        </View>
      ))}
    </View>
  );
}
