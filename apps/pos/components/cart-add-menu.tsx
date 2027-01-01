// v2's cart "+" menu (WCPOS monorepo `packages/core/src/screens/main/pos/cart/add-cart-items-menu.tsx`) lists
// Add custom item (v2 a1c1d3340 / core.json:1074), Add Fee, Add Discount and Add Shipping, each opening a panel over the products.
import { useContext, useEffect, useState } from 'react';
import type { ComponentProps, JSX } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';
import type { RxCollection } from 'rxdb';
import { Cart, ChargeForm, createSvgIcon, DiscountForm, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, IconButton, Text } from '@tallyui/components';
import { CUSTOM_LINE_FACTS_ORDER_CREATE_VERSION } from '@tallyui/pos';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import type { PanelPosition } from '../lib/catalogue/catalogue-view-state';
import type { CustomerSource } from '../lib/customers/customer-source';
import { useChord } from '../lib/sale/use-search-chord';
import { cartLogger, useAssignCustomer } from '../lib/sale/cart-log';
import { AddCustomerDialog } from './add-customer-dialog';
import { AppRailArea } from './app-rail';
import { CartAddPanel } from './cart-add-panel';
import { CouponPicker } from './coupon-entry';
import { BoxIcon } from './icons';
import { Segmented } from './segmented';

const PlusIcon = createSvgIcon('PlusIcon', () => <><Path d="M5 12h14" /><Path d="M12 5v14" /></>);
// v2's tabler addCustomer, invoice, tag and shipping glyphs, drawn at stroke 1.5 (monorepo components/src/icon/components/tabler/<name>.tsx).
const AddCustomerIcon = createSvgIcon('AddCustomerIcon', () => <Path d="M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0m8 12h6m-3-3v6M6 21v-2a4 4 0 0 1 4-4h4" />);
const InvoiceIcon = createSvgIcon('InvoiceIcon', () => <><Path d="M14 3v4a1 1 0 0 0 1 1h4" />
  <Path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2M9 7h1m-1 6h6m-2 4h2" /></>);
const TagIcon = createSvgIcon('TagIcon', () => <><Path d="M6.5 7.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0" />
  <Path d="M3 6v5.172a2 2 0 0 0 .586 1.414l7.71 7.71a2.41 2.41 0 0 0 3.408 0l5.592-5.592a2.41 2.41 0 0 0 0-3.408l-7.71-7.71A2 2 0 0 0 11.172 3H6a3 3 0 0 0-3 3" /></>);
const ShippingIcon = createSvgIcon('ShippingIcon', () => <><Path d="M5 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0m10 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0" />
  <Path d="M5 17H3V6a1 1 0 0 1 1-1h9v12m-4 0h6m4 0h2v-6h-8m0-5h5l3 5" /></>);
// v2's menu icon: 18 px in the row's text-foreground, gap-2 before the label (components/src/icon/index.tsx:27, menu-row/index.tsx:60,69).
const ICON = { size: 18, strokeWidth: 1.5, className: 'text-foreground' } as const;

type CartProps = ComponentProps<typeof Cart>;

export function CartAddMenu({ side, sale, taxClasses, shippingMethods, coupons, couponsOffered, customers = null, createCustomersBlockedReason, chords,
  canApplyDiscounts = true, canAddCustomLines = true, canEditTaxes = true }: {
  side: PanelPosition;
  sale: CartProps['sale'];
  taxClasses?: CartProps['taxClasses'];
  shippingMethods?: CartProps['shippingMethods'];
  coupons: RxCollection | null; // the synced coupons, when the app has them
  couponsOffered: boolean;      // the sale screen's coupon gate
  customers?: CustomerSource | null;     // the store's customers; without them there is no Add new customer
  createCustomersBlockedReason?: string; // why the cashier cannot create customers (v2's capability tooltip)
  chords?: boolean;                      // the till chords are live (sale-screen's gate)
  canApplyDiscounts?: boolean;           // the cashier's discount permission: the quick discount
  canAddCustomLines?: boolean;           // the cashier's custom line permission: custom item, fee and shipping
  canEditTaxes?: boolean;                // the cashier's tax permission: the tax controls of all three
}): JSX.Element {
  const assignCustomer = useAssignCustomer(sale);
  const storeCountry = useCatalogue().catalogue?.store?.address?.country;
  const area = useContext(AppRailArea);
  const [dialog, setDialog] = useState<'customer' | 'misc-product' | 'fee' | 'shipping' | 'discount' | 'discount-chord' | null>(null);
  const discountOpen = dialog === 'discount' || dialog === 'discount-chord';
  const [kind, setKind] = useState<'quick' | 'coupon'>('quick');
  // The sale screen stays mounted under a pushed area, so a rail press closes the panel, as Cart Settings does.
  useEffect(() => { setDialog(open => open === 'customer' ? open : null); }, [area]);
  const couponCollection = couponsOffered && coupons ? coupons : null;
  const discountOffered = canApplyDiscounts || couponCollection !== null;
  // v2's alt+d → pos.cart.discount opens this menu's Add Discount (pos/cart/add-cart-items-menu.tsx:41
  // useRegisterSurface('discount', …)), only on a cart with lines (commands.ts onOrder).
  useChord('KeyD', () => { setKind('quick'); setDialog('discount-chord'); },
    chords === true && discountOffered && sale.order.lineItems.length > 0 && dialog === null);
  const close = () => setDialog(null);
  // The Cart's own rule for its Add charge control (chargesOffered), and the cashier's permission.
  const chargesOffered = (sale.capabilities?.orderCreate ?? 0) >= 5 && canAddCustomLines;
  // A permission that goes while its dialog is open closes it: the menu no longer offers it.
  if (discountOpen ? !discountOffered : dialog !== null && dialog !== 'customer' && !chargesOffered) setDialog(null);
  // The Cart's own rule for a custom item's Virtual and Downloadable rows (ADR-099): each only when the store records it.
  const facts = (sale.capabilities?.orderCreate ?? 1) >= CUSTOM_LINE_FACTS_ORDER_CREATE_VERSION ? sale.capabilities?.customLineFacts : undefined;
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* v2's IconButton `plus` (pos/cart/add-cart-items-menu.tsx:47): `size-ctl` 44 px with the default glyph, 18 px
            (`size-4.5`) in text-muted-foreground (monorepo packages/components/src/icon-button/index.tsx:26,93; icon/index.tsx:27). */}
        <IconButton testID="cart-add-menu" accessibilityLabel="Add to cart" className="h-11 w-11">
          <PlusIcon testID="cart-add-menu-icon" size={18} className="text-muted-foreground" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* v2 menu-add-customer: first, then a separator; disabled with the reason when the cashier cannot create.
            Each item leads with v2's icon (pos/cart/add-cart-items-menu.tsx:54-95). */}
        {customers && <>
          <DropdownMenuItem testID="cart-add-menu-customer" disabled={createCustomersBlockedReason !== undefined}
            onPress={() => setDialog('customer')} className="items-start gap-2">
            <AddCustomerIcon testID="cart-add-menu-customer-icon" {...ICON} className="mt-px text-foreground" />
            <View>
              <Text>Add new customer</Text>
              {createCustomersBlockedReason !== undefined
                ? <Text className="text-xs text-muted-foreground">{createCustomersBlockedReason}</Text> : null}
            </View>
          </DropdownMenuItem>
          {(chargesOffered || discountOffered) && <DropdownMenuSeparator />}
        </>}
        {/* v2 pos/cart/add-cart-items-menu.tsx order: miscellaneous product, fee, discount, shipping. */}
        {chargesOffered && <DropdownMenuItem testID="cart-add-menu-misc-product" onPress={() => setDialog('misc-product')} className="gap-2">
          <BoxIcon testID="cart-add-menu-misc-product-icon" {...ICON} /><Text>Add custom item</Text></DropdownMenuItem>}
        {chargesOffered && <DropdownMenuItem testID="cart-add-menu-fee" onPress={() => setDialog('fee')} className="gap-2">
          <InvoiceIcon testID="cart-add-menu-fee-icon" {...ICON} /><Text>Add Fee</Text></DropdownMenuItem>}
        {discountOffered && <DropdownMenuItem testID="cart-add-menu-discount" onPress={() => { setKind('quick'); setDialog('discount'); }} className="gap-2">
          <TagIcon testID="cart-add-menu-discount-icon" {...ICON} /><Text>Add Discount</Text></DropdownMenuItem>}
        {chargesOffered && <DropdownMenuItem testID="cart-add-menu-shipping" onPress={() => setDialog('shipping')} className="gap-2">
          <ShippingIcon testID="cart-add-menu-shipping-icon" {...ICON} /><Text>Add Shipping</Text></DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {dialog === 'customer' && customers && <AddCustomerDialog source={customers} onClose={close} onCreated={assignCustomer}
      defaultCountry={storeCountry} />}
    {(dialog === 'misc-product' || dialog === 'fee' || dialog === 'shipping') &&
      <CartAddPanel testID={`add-${dialog}-dialog`} side={side} onClose={close}
        title={dialog === 'misc-product' ? 'Add custom item' : dialog === 'fee' ? 'Add Fee' : 'Add Shipping'}>
        <ChargeForm layout="dialog" kind={dialog === 'misc-product' ? 'custom' : dialog} currency={sale.order.currency} lineTax={sale.capabilities?.lineTax} taxClasses={taxClasses}
          shippingMethods={shippingMethods} taxReadOnly={!canEditTaxes}
          allowPercent pricesIncludeTax={sale.order.pricesIncludeTax} shippingNoTax={(sale.capabilities?.orderCreate ?? 0) >= 6} sku
          virtual={facts?.virtual === true} downloadable={facts?.downloadable === true}
          shippingTaxFromStore={sale.capabilities?.taxRounding?.granularity === 'woocommerce'} onClose={close}
          onApply={({ kind: chargeKind, name, amountMinor, taxStatus, taxClass, amountIncludesTax, methodId, percent, sku, virtual, downloadable }) => {
            const result = chargeKind === 'custom' ? sale.addCustomLine({ name, priceMinor: amountMinor, taxStatus, taxClass, sku, virtual, downloadable })
              : chargeKind === 'fee' ? sale.addFee({ name, amountMinor, taxStatus, taxClass, amountIncludesTax, percent })
                // No method picked goes as local pickup, as v2 does (pos/cart/add-shipping.tsx:76).
                : sale.addShipping({ name, amountMinor, taxStatus, taxClass, amountIncludesTax, methodId: methodId || 'local_pickup' });
            if (typeof result !== 'string') cartLogger.info(chargeKind === 'fee' ? `Fee added: ${name}` : chargeKind === 'shipping' ? `Shipping added: ${name}` : `${name} added to cart`);
            return typeof result === 'string' ? result : null;
          }} />
      </CartAddPanel>}
    {discountOpen &&
      <CartAddPanel testID="add-discount-dialog" title="Add Discount" side={side} onClose={close}>
        {/* v2's SegmentedControl under the header (pos/cart/add-discount-sheet.tsx:22-34). */}
        {couponCollection && canApplyDiscounts && <Segmented testID="add-discount-kind" label="Discount kind" value={kind}
          onChange={value => { if (value === 'quick' || value === 'coupon') setKind(value); }}
          segments={[{ value: 'quick', label: 'Quick discount', testID: 'add-discount-kind-quick' },
            { value: 'coupon', label: 'Coupon', testID: 'add-discount-kind-coupon' }]} />}
        {couponCollection && (kind === 'coupon' || !canApplyDiscounts)
          ? <CouponPicker sale={sale} coupons={couponCollection} currency={sale.order.currency} onClose={close} />
          : canApplyDiscounts && <DiscountForm layout="dialog" {...(dialog === 'discount-chord' ? { autoFocus: true } : {})} currency={sale.order.currency} onClose={close}
            onApply={discount => { const result = sale.applyDiscount(null, discount); if (result === null) cartLogger.info('Quick discount added'); return result; }} />}
      </CartAddPanel>}
  </>;
}
