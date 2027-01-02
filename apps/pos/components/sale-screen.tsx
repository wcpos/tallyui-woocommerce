import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import type { RxCollection } from 'rxdb';
import { Button, Receipt, SyncStatus, Text } from '@tallyui/components';
import { catalogueEntries, legStatus, saleTaxContexts, TAX_ADDRESS_ORDER_CREATE_VERSION, TaxProvider, taxProviderProps, taxSettingsForLocation, useSale, useTax } from '@tallyui/pos';
import { plainMoney, useFormatStoreMoney, useStoreMoney } from '../lib/money/store-money';
import { StoreMoneyFor } from '../lib/money/store-money-for';
import type { ServerCapabilities, StoreSettings } from '@tallyui/core';
import type { CatalogueEntry, CustomerSummary, OutboxState } from '@tallyui/pos';
import { createCustomersBlockedReason, deriveSellingCapabilities, deriveUserCapabilities, reportsBlockedReason, type CashierCapabilities } from '../lib/auth/capabilities';
import { useRequestContext } from '../lib/auth/request-context';
import { useSession } from '../lib/auth/session-context';
import { drawerFigureText, drawerVerbs, sheetMoney } from '../lib/cashier/sheet-figures';
import { signOutQuestion, startCountThen } from '../lib/cashier/sign-out-question';
import { inCartCounts } from '../lib/catalogue/tile-words';
import { needsAnyPick } from '../lib/catalogue/variation-match';
import { useCatalogue } from '../lib/catalogue/catalogue-context';
import { useCatalogueView } from '../lib/catalogue/catalogue-view-state';
import { useIsSaleSplit } from '../lib/layout/wide';
import { closeBeforeSwitching, useRegister } from '../lib/register/register-context';
import { REGISTER_ID } from '../lib/register/register-id';
import { buildReceiptIdentity } from '../lib/receipts/receipt-identity';
import { printReceipt } from '../lib/receipts/print-receipt';
import { usePrintHold } from '../lib/receipts/use-print-hold';
import { useReceiptPrintCount } from '../lib/receipts/use-receipt-print-count';
import { formatPrintedAt } from '../lib/receipts/use-receipt-printed-at';
import { useStoreZone } from '../lib/sale/store-settings-context';
import { pickReceiptTemplate, receiptPaperWidth, receiptStoreTax, receiptTemplateIdFor, renderedStoreReceipt, type StoreReceiptTax } from '../lib/receipts/store-receipt';
import { useStoreTemplates } from '../lib/receipts/use-store-templates';
import { storeStuckText, useOutbox } from '../lib/sale/outbox-context';
import { isSaleOpen } from '../lib/sale/sale-open';
import { useHoldStoreSettings } from '../lib/sale/store-settings-context';
import { cartLogger, useAssignCustomer } from '../lib/sale/cart-log';
import { useCartRestore } from '../lib/sale/use-cart-restore';
import { useCheckoutBack } from '../lib/sale/use-checkout-back';
import { useCorrectedOrders } from '../lib/sale/use-corrected-orders';
import { useChord } from '../lib/sale/use-search-chord';
import { useLateDefault } from '../lib/sale/use-late-default';
import { useLeaveDeletedReceipt } from '../lib/sale/use-leave-deleted-receipt';
import { useLeaveTill } from '../lib/sale/use-leave-till';
import { useNoHeldEnter } from '../lib/sale/use-no-held-enter';
import { hasPayment, useParkAndResume } from '../lib/sale/use-park-and-resume';
import { useParkedDrafts } from '../lib/sale/use-parked-drafts';
import { useParkedCarts } from '../lib/sale/use-parked-carts';
import { useTenderCancel } from '../lib/sale/use-tender-cancel';
import { recordedMethods, sendsMethodIds, TILL_CASH_ROUNDING, useSinglePaymentMethods, useTillPaymentMethods } from '../lib/sale/till-payment-methods';
import { useSplitTender } from '../lib/sale/use-split-tender';
import { useShippingMethods } from '../lib/sale/use-shipping-methods';
import { useVoidsInMotion } from './split-tender-pane';
import { useOfflineLegs } from '../lib/sale/offline-legs';
import { useTenderStart } from '../lib/sale/use-tender-start';
import { useVoidSale } from '../lib/sale/use-void-sale';
import { saleDiscountCodes } from '../lib/sale/discount-codes';
import { taxClassOptions } from '../lib/sale/tax-classes';
import { taxRateLabel } from '../lib/sale/tax-labels';
import { refuseLockedAdd, tillLock } from '../lib/sale/till-lock';
import { holdsSomething, openWithoutProducts } from '../lib/sale/typed-address';
import { saleScanHandlers } from '../lib/scan/sale-scan';
import { useScanEnds } from '../lib/scan/use-scan-clears-amount';
import { useWedgeScanner } from '../lib/scan/use-wedge-scanner';
import { backorderToast, entryStockDocs, evaluateStock, existingCartQuantity, lineStockDocs, stockGuardToast, stockNotLoadedToast } from '../lib/stock/stock-guard';
import { stockStopText, unmetStock } from '../lib/stock/conditions';
import { holdTill } from '../lib/till-hold';
import { SENDING_A_SALE, useStorageStop } from '../lib/storage-health';
import { toast } from '../lib/toast/toast';
import { showAddedToCartToast } from '../lib/toast/added-to-cart-toast';
import { sayAboutCashier, sayAtTill, unsayAtTill } from '../lib/toast/till-message';
import { withRemovedToasts } from '../lib/toast/removed-from-cart-toast';
import type { TenderVoidCollection } from '../lib/sale/tender-voids';
import type { ParkedCartCollection } from '../lib/sale/parked-carts';
import { VariantChooser } from './variant-chooser';
import { CatalogueView, PosBar } from './catalogue-view';
import type { CatalogueViewProps } from './catalogue-view';
import type { CustomerSource } from '../lib/customers/customer-source';
import { useSaveToCustomer } from '../lib/customers/use-save-to-customer';
import { CartCustomer } from './cart-customer';
import { TaxBasedOnCaption } from './tax-based-on-caption';
import type { ReceiptMailer } from '../lib/receipts/receipt-mailer';
import type { ReceiptEmailCollection } from '../lib/receipts/receipt-emails';
import { ReceiptEmail } from './receipt-email';
import { ReceiptEmailsOff } from './missing-lists-notice';
import { ReceiptIdentity } from './receipt-identity';
import { ReceiptZoom } from './receipt-zoom';
import { ReceiptPrintSheet } from './receipt-print-sheet';
import { StoreReceipt } from './store-receipt';
import { ReceiptTemplateRow } from './receipt-template-row';
import { ReceiptPaidMoment } from './receipt-paid-moment';
import { ReceiptStoreLine } from './receipt-store-line';
import { ReceiptNotSent } from './receipt-not-sent';
import { ReceiptTotalsNotice } from './receipt-totals-notice';
import { canSyncOrder, isNeverStored, ReceiptSyncOrder } from './receipt-sync-order';
import { useReceiptSettings } from '../lib/receipts/receipt-settings';
import { RegisterControls } from './register-controls';
import { CheckoutColumn, leaveCheckout } from './checkout-column';
import { useSingleSave } from './tender-pane';
import { CheckoutIdentity } from './checkout-identity';
import { CheckoutOrderLines } from './checkout-order-lines';
import { CashierSheet, type CashierOption } from './cashier-sheet';
import { sheetRegister } from './cashier-sheet-register';
import { CouponRows } from './coupon-entry';
import { OpenOrderTabs, stripCartIds } from './open-order-tabs';
import { OpenOrdersList } from './open-orders-list';
import { PanelResizeHandle } from './panel-resize-handle';
import { AppRailArea } from './app-rail';
import { CartWithSettings } from './cart-settings';
import { CartConditionsNotice, StockWaitingNotice } from './cart-conditions-notice';
import { OrderDetailsSheet } from './order-details-sheet';
import { OpenSaleReceipt } from './open-sale-receipt';
import { KeyboardShortcutsSheet } from './keyboard-shortcuts-sheet';
import { CartNoteRow } from './cart-note-row';
import { LedgerPane } from './ledger-pane';
import { PosPhoneTabBar } from './pos-phone-tab-bar';

// Stores without a capabilities read stay on order.create v3 (no fees, shipping or custom lines).
// The connector gives customerTaxIdsCopied for every store, read or not; without it removed tax IDs lose their mark.
const DEFAULT_CAPABILITIES = { orderCreate: 3, customerTaxIdsCopied: true } as const;

export interface SaleScreenProps extends Omit<CatalogueViewProps, 'onSelect' | 'message' | 'onScan' | 'locked' | 'onSignOut' | 'twoPane'> {
  storeTax?: StoreReceiptTax;
  productsLoaded?: boolean;
  productsDownloaded?: boolean;
  cashierRef: string; parkedCarts?: ParkedCartCollection; parkedCartsMissing?: boolean; customers?: CustomerSource | null;
  mailer?: ReceiptMailer | null; receiptEmails?: ReceiptEmailCollection; receiptEmailsMissing?: boolean;
  storeSettings: StoreSettings; locale?: string;
  multiplePayments?: boolean;
  capabilities?: ServerCapabilities;
  /** The till's "Tax based on" caption: "Change setting" opens Settings › Tax. Without it the caption is not shown. */
  onOpenTaxSettings?: () => void;
  couponCollections?: { coupons: RxCollection; products: RxCollection };
  cashier?: CashierCapabilities;
  cashiers?: CashierOption[];
  onSwitchCashier?(uuid: string): Promise<string | null>;
  onRemoveCashier?(uuid: string): void;
  onAddCashier?(): void | Promise<string | null>;
  onSignOut(): void | Promise<string | null>;
  heldCartKey?: string;
  // The store's wp-admin, linked from the cashier sheet.
  adminUrl?: string;
  // The store's home URL; picks the demo store's own wording (ADR 0007).
  siteHome?: string;
  // Put on every new sale (v2's default customer); undefined while the app resolves it.
  defaultCustomer?: CustomerSummary | null;
}

/**
 * Whether the sync line shows. v2 draws nothing under its open-order strip while sales are up to date (cart/tabs.tsx,
 * cart/index.tsx: the strip is the last row, and a waiting or refused cart shows only as the tray's dot and its tab chip).
 * TallyUI 3.12.0's SyncStatus (components/src/sale/sync-status.tsx) exports no test of its own, so this mirrors its
 * condition for the bare "Sales are up to date.": line 110 `upToDate` (no sale pending; Tally passes no registerState),
 * line 121 (a refused sale is never up to date), and lines 142-143 (a missing store adds its detail even while up to
 * date). Tally passes no pullNotice. Any other state keeps SyncStatus's own words.
 */
export function syncLineShown(state: OutboxState): boolean {
  return state.pending > 0 || !!state.rejected || !!state.backendMissing;
}

/** Draws nothing. With the cart pane it comes and goes: the register draws its card, count or loading rows in the pane's place. */
function CartDrawn({ onChange }: { onChange: (drawn: boolean) => void }): null {
  useLayoutEffect(() => { onChange(true); return () => onChange(false); }, [onChange]);
  return null;
}

export function SaleScreen(props: SaleScreenProps): JSX.Element {
  return <TaxProvider {...taxProviderProps(props.storeSettings)}><SaleScreenInner {...props} /></TaxProvider>;
}

function SaleScreenInner(props: SaleScreenProps): JSX.Element {
  const formatMoney = useFormatStoreMoney();
  const zone = useStoreZone();
  const storeMoney = useStoreMoney();
  const { connector, currency, parkedCarts, mailer, receiptEmails } = props;
  const [viewState, setViewState] = useCatalogueView();
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const [groupWidth, setGroupWidth] = useState(0);
  const effective: CashierCapabilities = props.cashier ?? { known: false, reason: 'Your permissions have not been read from the store.' };
  const selling = deriveSellingCapabilities(effective);
  const closureDenied = reportsBlockedReason(effective) && (effective.known ? 'You need the Reports permission to see closure details.' : reportsBlockedReason(effective));
  const outbox = useOutbox();
  const auth = useSession() as ReturnType<typeof useSession> | null;
  const register = useRegister();
  // The store's receipt templates, read once per till mount; without a session there is no store to ask.
  const requestContext = useRequestContext(connector, auth?.session ?? null);
  const storeTemplates = useStoreTemplates(auth?.session ? connector : undefined, requestContext, 'receipt');
  // The order whose store receipt frame has loaded; until then the auto print waits.
  const [frameLoaded, setFrameLoaded] = useState<string | null>(null);
  // The cashier's receipt template pick, in memory and for one order (v2 use-template-renderer.ts:267-285).
  const [templatePick, setTemplatePick] = useState<{ orderId: string; id: string } | null>(null);
  const corrected = useCorrectedOrders(outbox.enabled ? outbox.orders : null, parkedCarts, !!register?.setting);
  // Null while it waits, as while the store opens: useSale takes undefined for a till without one.
  const outboxOrders = corrected.orders ?? null;
  // The store itself is open: only the check of its drafts is waited for, however late the opening ended.
  const checking = outbox.enabled && !!outbox.orders && !outboxOrders;
  const orderStore = !outbox.enabled || outboxOrders ? 'ready' : (checking ? corrected.failed : outbox.openFailed) ? 'failed' : 'opening';
  const discountCodes = useMemo(() => props.couponCollections && outboxOrders
    ? saleDiscountCodes({ ...props.couponCollections, orders: outboxOrders }) : undefined, [props.couponCollections, outboxOrders]);
  const capabilities: ServerCapabilities = props.capabilities ?? DEFAULT_CAPABILITIES;
  const orderCreate = capabilities.orderCreate ?? 0;
  // #722: each sale is taxed for its customer's address as WooCommerce's tax_based_on picks it; saleTaxContexts
  // re-matches only at order.create 8, below which the server taxes on the shop base (every customer gets the store's rates).
  const taxContextFor = useMemo(() => saleTaxContexts(props.storeSettings, { orderCreateVersion: orderCreate }),
    [props.storeSettings, orderCreate]);
  const readsAddress = orderCreate >= TAX_ADDRESS_ORDER_CREATE_VERSION;
  const tax = useTax();
  const { rounding } = tax;
  // useSale's own coupon gate (codesFor): the UI shows only when applyCoupon can succeed.
  const couponsOffered = capabilities.coupons === true && (capabilities.orderCreate ?? 0) >= 6
    && !!discountCodes && discountCodes.supports({ capabilities, rounding });
  // Adding or removing a coupon also takes the cashier's permission; an applied one shows and counts without it.
  const couponsAllowed = couponsOffered && selling.canApplyCoupons;
  // The library keeps the open sale here through a page change or a reload.
  const draftCollection = outboxOrders?.database.collections.drafts;
  // A half-restored parked cart is still stored as itself: saved as the open sale too, a reload would bring it back twice.
  const [filling, setFilling] = useState(false);
  const lateDefault = useLateDefault(props.defaultCustomer);
  const sale = useSale({ currency, calcDiscountsSequentially: props.storeSettings.calcDiscountsSequentially }, {
    registerId: REGISTER_ID, cashierRef: props.cashierRef,
    capabilities,
    taxContextFor,
    session: register?.saleSession,
    earlierCash: register?.actions,
    onSaleCompleted: outbox.enabled ? outbox.record : undefined,
    isStored: outbox.enabled ? outbox.isStored : undefined,
    orders: outboxOrders,
    drafts: filling ? undefined : draftCollection,
    discountCodes,
    defaultCustomer: lateDefault.given,
  });
  const saleRef = useRef(sale);
  saleRef.current = sale;
  // Another tab gets the till only after the payment: money taken may be stored nowhere yet. A layout effect, so that no
  // other tab's request comes between the render and the hold. A cancelled payment stays on the order as voided: it holds nothing.
  const paying = sale.saving || sale.stage.kind === 'tender' || (sale.stage.kind === 'cart' && sale.order.payments.some(p => legStatus(p) !== 'voided'));
  useLayoutEffect(() => paying ? holdTill('payment') : undefined, [paying]);
  const saveToCustomer = useSaveToCustomer({ source: props.customers, order: sale.order,
    canEdit: deriveUserCapabilities(effective).canEditCustomers, who: `${props.siteHome}|${props.cashierRef}` });
  const saleSettings = useHoldStoreSettings(isSaleOpen(sale.stage, sale.order), props.storeSettings,
    sale.stage.kind === 'cart' ? openWithoutProducts(sale.order) : undefined);
  const bindLiveSale = register?.bindLiveSale;
  // @tallyui 5.6.1: the open session counts the live sale's taken legs; re-bound when its payments or stage change so the register re-reads them.
  useEffect(() => { bindLiveSale?.(() => saleRef.current.registerView()); }, [bindLiveSale, sale.order.payments, sale.stage.kind]);
  useEffect(() => () => { bindLiveSale?.(null); }, [bindLiveSale]);
  const taxLabel = useMemo(() => taxRateLabel(sale.taxLocation
    ? taxSettingsForLocation(props.storeSettings, sale.taxLocation.location) : props.storeSettings),
    [props.storeSettings, sale.taxLocation]);
  // Avoid counting itemised coupons twice, matching v2 cart/totals.tsx:121-148.
  const couponDiscountMinor = couponsOffered && props.couponCollections
    ? (sale.order.display.coupons ?? []).reduce((sum, coupon) => sum + coupon.amountMinor, 0) : undefined;
  const assignCustomer = useAssignCustomer(sale);
  const inCart = useMemo(() => inCartCounts(sale.order.lineItems), [sale.order.lineItems]);
  const unmet = useMemo(() => props.storeSettings.preventOverselling === true && props.productsLoaded !== false
    ? unmetStock(sale.order.lineItems, props.products, connector.traits.product.getId, props.productsDownloaded) : [],
    [props.storeSettings.preventOverselling, props.productsLoaded, sale.order.lineItems, props.products, connector.traits.product.getId, props.productsDownloaded]);
  const receiptOrderId = sale.stage.kind === 'receipt' ? sale.stage.posOrder.id : null;
  const printCount = useReceiptPrintCount(receiptOrderId);
  const [receiptSettings] = useReceiptSettings();
  // The one rule for every exit of the receipt: they wait for the automatic print.
  const { held, attempted } = usePrintHold(receiptOrderId, receiptSettings.autoPrint);
  useLeaveDeletedReceipt(outboxOrders, receiptOrderId, held, () => { sale.newSale(); });
  const split = useIsSaleSplit();
  const [cartOpen, setCartOpen] = useState(false);
  const [cartDrawn, setCartDrawn] = useState(false);
  // v2 (columns)/index.tsx:25-37: a checkout brings the Cart tab forward, also while the window is wide.
  useEffect(() => { if (sale.stage.kind === 'tender') setCartOpen(true); }, [sale.stage.kind]);
  // The register panel lives in RegisterControls (the cart side); the cashier sheet's drawer door, on the bar over the
  // cart, is the one way into it (v2 register-bar.tsx: "the avatar's sheet is the one door to the panel").
  const [registerPanelOpen, setRegisterPanelOpen] = useState(false);
  const tenderCancel = useVoidsInMotion(useTenderCancel(sale, {
    collection: () => (outbox.enabled && outbox.orders!.database.collections.tender_voids) as TenderVoidCollection,
    sessionId: register?.saleSession?.id, cashierRef: props.cashierRef,
  }));
  const singleSave = useSingleSave(sale);
  // Here for the life of the screen: a scan can start before the payment pane and end on it.
  const scanEnds = useScanEnds();
  // The store's payment methods, for both paths. ADR-094 D5: the split path mounts its pane only once a connector has answered.
  const methodsConnector = outbox.enabled && auth?.session ? connector : undefined;
  const shippingMethods = useShippingMethods(methodsConnector, requestContext);
  const methodIdsSent = sendsMethodIds(orderCreate, sale.order);
  // The single path keeps its own tiles while a payment is taken: a list held here would hide from Try again what the store switched on.
  const tillMethods = useTillPaymentMethods(methodsConnector, requestContext, props.multiplePayments === true && sale.stage.kind === 'tender',
    sale.order.lineItems.length > 0 ? sale.order.id : undefined, props.multiplePayments !== true || methodIdsSent);
  const { methods, ready, problem } = tillMethods;
  const splitMethods = useMemo(() => recordedMethods({ methods, ready, problem }, props.multiplePayments !== true || methodIdsSent),
    [methods, ready, problem, props.multiplePayments, methodIdsSent]);
  const splitMethodsReady = props.multiplePayments === true && methodsConnector !== undefined && splitMethods.ready;
  // Held here, above both layouts: the typed amount and the split plan outlive the pane that shows them.
  const splitTender = useSplitTender({ sale, methods: splitMethods.methods, ready: splitMethodsReady, cashRounding: TILL_CASH_ROUNDING, scanEnds });
  // Only a payment being entered keeps the tiles. A restored sale can hold a payment even without a time.
  const singleMethods = useSinglePaymentMethods(tillMethods, sale.order.payments.some(p => legStatus(p) !== 'voided' && !sale.tenderHeld(p.id)));
  const { cancelling, requestCancel, removeLeg } = tenderCancel;
  const offlineLegs = useOfflineLegs(sale.order.id);
  // WCPOS v2 checkout-column.tsx:32-34: Escape is the tender's own Back; in the cancel view the cashier picks Keep or Cancel.
  useCheckoutBack(() => leaveCheckout(sale, outbox.enabled && props.multiplePayments === true, requestCancel),
    { enabled: sale.stage.kind === 'tender' && !cancelling });
  useNoHeldEnter(sale.stage.kind === 'tender');
  const cartRestore = useCartRestore(sale, props.products, connector.traits.product, currency, setFilling);
  const parkedDrafts = useParkedDrafts(draftCollection, { sessionsOn: !!register?.setting, registerId: REGISTER_ID, cartId: sale.order.id, orders: outboxOrders });
  const parkedStore = useParkedCarts(parkedCarts);
  const { parked, park, resume, resumeCart, hold, currentOpenedAt, resuming } = useParkAndResume(sale, {
    store: parkedStore, cartRestore, heldCartKey: props.heldCartKey, drafts: { collection: draftCollection, parked: parkedDrafts },
    storeWait: orderStore === 'opening' ? 'opening' : checking && orderStore === 'failed' ? 'stuck' : undefined, catalogueReady: props.status === 'ready', say: sayAtTill,
    registerClosed: !!register?.enabled && !register.loading && !register.saleSession,
    registerUnbound: !!register?.unbound, parkedCartsMissing: props.parkedCartsMissing,
  });
  lateDefault.follow(sale, currentOpenedAt !== undefined);
  const { catalogue } = useCatalogue();
  // Asked at every press that takes money, finishes or voids a sale (#1006).
  const storage = useStorageStop(catalogue?.db);
  const startTender = useTenderStart(sale, { register, say: sayAtTill, unsay: unsayAtTill, orderStore, storageRefuses: storage.refuses });
  const paymentCounts = hasPayment(sale.order);
  // Stock cannot be checked: the products are not read yet, or their download has not ended and none, or not a line's, is stored.
  const stockWaiting = props.storeSettings.preventOverselling === true && (props.productsLoaded === false || unmet.some(u => u.fix === 'wait')) && !paymentCounts;
  function startTenderChecked(method: 'cash' | 'external') {
    // Stock was checked when the first payment was taken. Checkout is the only way to finish or cancel it.
    if (paymentCounts) return startTender(method);
    if (stockWaiting) {
      cartLogger.info('Checkout blocked, stock not loaded');
      return;
    }
    // v2 pay.tsx:69-74: the notice is the cashier's cue; no toast when checkout is blocked.
    if (unmet.length > 0) {
      cartLogger.info(`Checkout blocked, ${unmet.length} to fix`, { unmet: unmet.map(u => u.lineId) });
      return;
    }
    return startTender(method);
  }
  const [listOpen, setListOpen] = useState(false);
  // Leaving the cart stage unmounts the strip, which uncovers the cart: coming back never finds the list open (v2 cart/tabs.tsx:109-114).
  useEffect(() => { if (sale.stage.kind !== 'cart') setListOpen(false); }, [sale.stage.kind]);
  useEffect(() => { if (sale.stage.kind === 'receipt') sayAtTill(undefined); }, [sale.stage.kind]);
  useEffect(() => () => {
    sayAtTill(undefined);
    sayAboutCashier(undefined);
  }, []);
  const [variants, setVariants] = useState<CatalogueEntry<any>[]>();
  // v2's autoShowReceipt off (use-complete-order-flow.ts): with no auto print either, a finished sale goes straight
  // back to an empty till, once per order. With auto print on, the receipt stage renders so the print area exists.
  useEffect(() => {
    if (receiptOrderId !== null && !receiptSettings.autoShow && !receiptSettings.autoPrint) sale.newSale();
  }, [sale.stage.kind, receiptOrderId]);

  // v2's cart foot (cart/foot.tsx, buttons/pay.tsx): one "Checkout {total}" opens the tender on Cash (the single pane without Cash: on Card), where the cashier
  // picks the method, and the ⋮'s one item opens the Order details sheet, which holds Void (cart/order-sheet.tsx).
  // v2 voids at once and offers Undo (pos/hooks/use-void-order.ts): Undo brings the voided cart back as resumeCart does.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const area = useContext(AppRailArea);
  // This screen stays mounted under a pushed area, so a rail press closes both sheets, as Cart Settings does.
  useEffect(() => { setDetailsOpen(false); setBillOpen(false); }, [area]);
  const counting = !!register?.enabled && register.session?.status === 'counting';
  // v2 user-sheet.tsx:734-748 ends at the count, which the tabs show in the cart pane. On a change only: Products stays a press away.
  useEffect(() => { if (counting) setCartOpen(true); }, [counting, area]);
  const voiding = useVoidSale(sale, { resumeCart, say: sayAtTill, openedAt: currentOpenedAt, storageRefuses: storage.refuses });
  const voidOffered = voiding.offered && selling.canVoidSales;
  const { changeCashier, signOut, switching } = useLeaveTill(sale, {
    hold, onSwitchCashier: props.onSwitchCashier, onAddCashier: props.onAddCashier, onSignOut: props.onSignOut,
    // Its own toast: a refused switch may not close what a resumed sale lost.
    say: sayAboutCashier,
  });
  // A line, not a toast: it stands for as long as the switch waits, up to 30 s.
  const messageLine = switching ? 'Switching cashier…' : undefined;
  const checkout = {
    onCheckout: () => { void startTenderChecked(props.multiplePayments !== true && singleMethods[0]?.id === 'pos_card' ? 'external' : 'cash'); },
    actions: [{ label: 'Order details', onPress: () => setDetailsOpen(true) }],
  };

  // v2 use-add-product.ts:77-85 / use-add-variation.ts: a closed or counting register refuses every add, and says so.
  const lock = tillLock(register);
  // v2's `onTill` (extensions/commands/commands.ts:13-18): the chords only on the till, never at checkout or on the
  // receipt. v2's `inCart` also needs the cart shown (`hasSurface('cart')`): on a phone, the Cart tab selected.
  // The cart is not shown behind the register card or the count.
  const chords = props.searchChord !== false && sale.stage.kind === 'cart';
  const phoneLayout = !split;
  const cartChords = chords && lock === null && (!phoneLayout || cartOpen);
  const hasLines = sale.order.lineItems.length > 0;
  const canStartNew = cartChords && (hasLines || holdsSomething(sale.order));
  const storeCountry = catalogue?.store?.address?.country;
  const stripIds = stripCartIds(parked, sale.order, currentOpenedAt);
  // A finished sale still has its lines, on the receipt or when another order finished it, and it is not open.
  const openCarts = sale.stage.kind === 'cart' && !sale.finishedElsewhere ? stripIds.length : parked.length;
  // v2 hotkeys.web.tsx: a chord whose previous run has not settled is dropped.
  const chordBusy = useRef(false);
  const runChord = (action: () => Promise<string | null>) => {
    if (chordBusy.current) return;
    chordBusy.current = true;
    action().then(result => { if (typeof result === 'string') sayAtTill(result); },
      error => sayAtTill(error instanceof Error ? error.message : String(error)))
      .finally(() => { chordBusy.current = false; });
  };
  // v2 provider.tsx:57-75 selectOrder: the strip's carts wrap at both ends; the blank cart sits past the last one.
  const stepCart = (step: 1 | -1) => {
    const at = stripIds.indexOf(sale.order.id);
    const target = stripIds[at < 0 ? (step > 0 ? 0 : stripIds.length - 1) : (at + step + stripIds.length) % stripIds.length];
    if (target !== sale.order.id) runChord(() => resume(target));
  };
  useChord('KeyN', () => runChord(park), canStartNew);
  useChord('ArrowLeft', () => stepCart(-1), cartChords && stripIds.length > 1);
  useChord('ArrowRight', () => stepCart(1), cartChords && stripIds.length > 1);
  useChord('KeyP', checkout.onCheckout, cartChords && hasLines);
  // v2's alt+v `pos.cart.void` (commands.ts:40-43): what the Order details Void runs, Undo included, while it is offered.
  useChord('KeyV', voiding.voidSale, cartChords && voidOffered);
  // v2's alt+slash `pos.help.open` has no `when`; its sheet greys each row by the gate its chord uses here.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useChord('Slash', () => setShortcutsOpen(true), props.searchChord !== false);
  const onCart = cartChords && hasLines, canStep = cartChords && stripIds.length > 1;
  const shortcuts = { 'pos.search.focus': chords, 'pos.checkout.open': onCart, 'pos.cart.new': canStartNew, 'pos.cart.previous': canStep,
    'pos.cart.next': canStep, 'pos.cart.discount': onCart && (selling.canApplyDiscounts || couponsAllowed),
    'pos.cart.void': cartChords && voidOffered, 'pos.help.open': true };

  function onSelect(doc: any) {
    try {
      const entries = catalogueEntries([doc], connector.traits.product, { currency });
      if (!entries.length) {
        sayAtTill(`${connector.traits.product.getName(doc)} has no options to sell`);
        return;
      }
      // v2 variable-actions.tsx:44-57 opens the variations popover for every variable product: a lone variation
      // that leaves an attribute open ("Any") waits on the cashier's pick; any other lone entry adds at once.
      const groups = connector.traits.product.getVariantOptions?.(doc) ?? [];
      if (entries.length === 1 && !needsAnyPick(groups, [entries[0].variant])) onAdd(entries[0]);
      else setVariants(entries);
    } catch (error) {
      sayAtTill(error instanceof Error ? error.message : String(error));
    }
  }

  function addChecked(entry: CatalogueEntry<any>): boolean | 'refused' {
    if (refuseLockedAdd(lock)) return false;
    try {
      const productName = connector.traits.product.getName(entry.product);
      const name = entry.variant.title ? `${productName} · ${entry.variant.title}` : productName;
      let stock: ReturnType<typeof evaluateStock> | undefined;
      if (props.storeSettings.preventOverselling === true) {
        const docs = entryStockDocs(entry);
        // The add starts the next sale first (v2 #2861), so the finished sale's lines do not count.
        const existing = sale.stage.kind === 'receipt' ? 0
          : existingCartQuantity(sale.order.lineItems, connector.traits.product.getId(entry.product), entry.variant.id, docs);
        stock = evaluateStock(docs, existing, 1);
        if (!stock.allowed) {
          toast({ title: stockGuardToast(stock, name)!, type: 'warning' });
          return 'refused';
        }
      }
      const result = sale.add(entry, connector.traits.product);
      if (typeof result === 'string') {
        sayAtTill(result);
        return false;
      }
      cartLogger.info(`${connector.traits.product.getName(entry.product)} added to cart`, { variantId: entry.variant.id });
      if (stock?.warning === 'backorder') toast({ title: backorderToast(name), type: 'warning' });
      setVariants(undefined);
      return true;
    } catch (error) {
      sayAtTill(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  // v2 pos/hooks/stock-guard-hook.ts:139-165: guard raises with the edited line excluded.
  function setQuantityChecked(lineId: string, quantity: number): string | null {
    const line = sale.order.lineItems.find(item => item.id === lineId);
    // Reopened store lines are not re-guarded until the till carries `_reduced_stock`.
    if (props.storeSettings.preventOverselling !== true || !line || line.custom || line.storeLineId !== undefined || quantity <= line.quantity) {
      return sale.setQuantity(lineId, quantity);
    }
    const docs = lineStockDocs(props.products, connector.traits.product.getId, line);
    if (!docs) {
      toast({ title: stockNotLoadedToast(line.name), type: 'warning' });
      return stockNotLoadedToast(line.name);
    }
    const existing = existingCartQuantity(sale.order.lineItems.filter(item => item.id !== lineId), line.productId, line.variantId, docs);
    const result = evaluateStock(docs, existing, quantity);
    if (!result.allowed) {
      toast({ title: stockGuardToast(result, line.name)!, type: 'warning' });
      return stockGuardToast(result, line.name)!;
    }
    const refused = sale.setQuantity(lineId, quantity);
    if (refused === null && result.warning === 'backorder') toast({ title: backorderToast(line.name), type: 'warning' });
    return refused;
  }

  function addEntry(entry: CatalogueEntry<any>): boolean {
    return addChecked(entry) === true;
  }

  function onAdd(entry: CatalogueEntry<any>): boolean {
    const added = addEntry(entry);
    if (added) showAddedToCartToast(connector.traits.product.getName(entry.product));
    return added;
  }

  const { onScan: scanAdd, onTenderScan, matchesNothing } = saleScanHandlers({
    products: props.products, traits: connector.traits.product, currency, add: addChecked, showOutOfStock: viewState.showOutOfStock,
    productsDownloaded: props.productsDownloaded,
  });
  // v2 use-barcode.ts:173-181: refused before the lookup, so a locked till never reads a scan as "not found".
  // A typed word that is no code is a search, locked or not: v2's search box (products/index.tsx:418,578) reports nothing on Enter.
  const onScan = (code: string, typed?: boolean) => typed && matchesNothing(code) ? 'search' as const
    : refuseLockedAdd(lock) ? 'keep' as const : scanAdd(code);

  const drawerFigure = drawerFigureText(register, minor => sheetMoney(minor, currency, props.locale, storeMoney));
  const signOutTitle = signOutQuestion(register, drawerFigure);
  const cartEmpty = !sale.order.lineItems.length;
  // The next register starts at its own opening card, so nothing of this one is left behind: its drawer first, then the cart.
  // A product, a fee or a shipping line holds the till, as v2's isCartEmpty (cart-restart.ts); a finished sale does not.
  const cartHolds = sale.stage.kind !== 'receipt' && [sale.order.lineItems, sale.order.fees, sale.order.shipping].some(lines => lines?.length);
  const switchBlocked = register?.session ? closeBeforeSwitching(register.registerName)
    : !cartHolds ? undefined : 'Finish or park the current sale before switching registers.';
  const switchRegister = async (id: string) => {
    const moved = await register.switchRegister(id);
    // The finished sale is the old register's: the new one starts at the next.
    if (moved && saleRef.current.stage.kind === 'receipt') saleRef.current.newSale();
    return moved;
  };
  const cashierControl = props.onSwitchCashier ? <CashierSheet name={props.cashierName} cashiers={props.cashiers ?? []}
      onSwitch={changeCashier} onAddAnother={() => changeCashier()} onSignOut={signOut}
      openRegister={register && signOutTitle ? { title: signOutTitle, onClose: () => startCountThen(register, () => setCartOpen(true)) } : undefined}
      onRemove={props.onRemoveCashier}
      drawerRegister={signOutTitle ? register?.registerName ?? 'This till' : undefined}
      paying={sale.stage.kind === 'tender' || sale.saving}
      counting={counting} reading={!!register?.enabled && register.loading}
      storeName={props.storeName}
      register={sheetRegister(register, { blocked: switchBlocked, onOpen: register?.refreshRegisters, onSwitch: switchRegister })}
      signedInAt={auth?.session?.signedInAt} awaitingStore={outbox.enabled ? outbox.state.pending : 0}
      openCarts={openCarts}
      sales={outboxOrders ? { orders: outboxOrders, cashierRef: props.cashierRef, currency, locale: props.locale } : null}
      drawer={drawerFigure ? { figure: drawerFigure,
        ...drawerVerbs(register, id => id === props.cashierRef ? props.cashierName : undefined, zone) } : undefined}
      // On a narrow screen the register panel lives in the cart pane, so the door selects the Cart tab first
      // (setCartOpen(true)); on a wide screen both panes are up and setCartOpen changes nothing.
      onOpenDrawer={register?.enabled ? () => { setCartOpen(true); setRegisterPanelOpen(true); } : undefined}
      adminUrl={props.adminUrl}
    /> : props.cashierControl;
  // v2 draws its RegisterBar as the cart column's first row (cart/index.tsx), so the catalogue starts with its search row.
  const bar = <PosBar {...props} onSignOut={signOut} cashierControl={cashierControl} />;
  // The chooser takes the catalogue's place, so the line the catalogue would draw goes above it.
  const browse = variants ? (
    <>
      {messageLine ? <Text>{messageLine}</Text> : null}
      <VariantChooser entries={variants} currency={currency} traits={connector.traits.product} onSelect={onAdd} onClose={() => setVariants(undefined)} />
    </>
  ) : <CatalogueView {...props} onSelect={onSelect} onAddEntry={onAdd} onScan={onScan} message={messageLine}
    tax={tax} locked={lock} inCartCounts={inCart} hideBar twoPane={split}
    // v2 pos/products/footer.tsx:53, gated on calcTaxes: the connector sets taxBasedOn only when calc_taxes is yes. Below
    // order.create 8 the sale is taxed on the shop base whoever the customer is, so the panel shows the shop address.
    // An address typed for a guest is on the order too.
    captionStart={sale.taxLocation && props.onOpenTaxSettings ? <TaxBasedOnCaption settings={props.storeSettings}
      calcTaxes={props.storeSettings.taxBasedOn !== undefined} onChangeSetting={props.onOpenTaxSettings}
      location={readsAddress && !sale.order.addresses ? sale.taxLocation : { ...sale.taxLocation, hasCustomer: readsAddress }} /> : undefined}
    // v2's `onTill`: Alt+F only on the till's own route, never at checkout; the phone till brings Products forward.
    searchChord={chords} onRevealSearch={phoneLayout ? () => setCartOpen(false) : undefined}
    viewState={viewState} onViewStateChange={setViewState} cashierControl={cashierControl} />;
  const tendering = sale.stage.kind === 'tender';
  // With the tabs a payment is what the Cart tab shows, unless the register draws something in the cart's place.
  const payShown = !split && tendering && cartDrawn;
  // WCPOS v2's two-pane checkout: wide, the tender takes the products column and the cart column keeps the ledger.
  const checkoutColumn = <CheckoutColumn sale={sale} outbox={outbox.enabled} multi={props.multiplePayments === true}
    wide={split} cancel={tenderCancel} offlineLegs={offlineLegs} singleSave={singleSave} scanEnds={scanEnds} singleMethods={singleMethods} tender={splitTender}
    stockStop={stockStopText(unmet)} storage={storage}
    methodsReady={splitMethodsReady} problem={splitMethods.problem}
    reading={tillMethods.reading} retry={tillMethods.retry} />;
  const syncLine = outbox.enabled && syncLineShown(outbox.state) ? <View testID="sync-status">
    <SyncStatus state={outbox.state} />
    {outbox.storeUnread && <Text testID="sync-status-store-unread" className="px-4 pb-2 text-xs text-muted-foreground">
      {outbox.storeStuck ? storeStuckText('new sales')
        : "This till could not read the store's settings, so new sales wait here. It keeps trying and sends them once the store answers."}
    </Text>}
  </View> : null;
  // v2's cart column paints its own surface, white in Light (pos/cart/index.tsx:75 `isColumn ? 'bg-cart'`, :187), and
  // its rows sit 8 px in (cart/foot.tsx:35 `gap-2 p-2`; cart-header.tsx:119 `px-2 py-2`).
  const cartPane = (
    <View testID={payShown ? undefined : 'cart-pane'} className="flex-1 bg-card p-2">
      {!split && !tendering && messageLine ? <Text>{messageLine}</Text> : null}
      {sale.stage.kind === 'cart' ? (
        <>
          {/* M6's order notes can take the price-change reason via onPriceChange. */}
          {/* B7: quantity and price open keypad popovers, as v2's cart/cells/quantity-keypad.tsx and cart/cells/price.tsx do. */}
          <CartWithSettings sale={{ ...sale, startTender: startTenderChecked, setQuantity: setQuantityChecked }} selling={selling} lineEditor="popover" lineCommit="close" taxClasses={taxClassOptions(props.storeSettings.taxClassSlugs)}
            // v2 packages/components/src/quantity-keypad/LEDGER.md: every close but Escape keeps the typed number.
            shippingMethods={shippingMethods}
            notice={<>{stockWaiting && hasLines ? <StockWaitingNotice notice={props.notice} unmet={unmet} /> : null}<CartConditionsNotice unmet={unmet.filter(u => u.fix !== 'wait')}
              onReduce={u => u.fit > 0 ? sale.setQuantity(u.lineId, u.fit) : withRemovedToasts(sale).remove(u.lineId)} onRemove={u => withRemovedToasts(sale).remove(u.lineId)} /></>}
            taxLabel={taxLabel} onOpenParked={() => setListOpen(true)}
            taxDisplay={props.storeTax?.taxTotalDisplay} // v2 cart/totals/taxes.tsx: one Total Tax row for 'single'
            afterSubtotal={couponsOffered && props.couponCollections ? <CouponRows sale={sale} removable={selling.canApplyCoupons} /> : undefined}
            couponDiscountMinor={couponDiscountMinor}
            // v2's cart "+" menu hosts the order discount, charges and coupons (the Coupon side of Add discount).
            orderActions={false} coupons={props.couponCollections?.coupons ?? null} couponsOffered={couponsAllowed}
            // B5/B6: v2's cart head row starts with the customer chip; Add new customer is in the + menu.
            customer={props.customers ? <CartCustomer sale={sale} source={props.customers} onChange={customer => { lateDefault.chose(); assignCustomer(customer); }} orderCreate={orderCreate} storeCountry={storeCountry} save={saveToCustomer} /> : null}
            customers={props.customers ?? null} createCustomersBlockedReason={createCustomersBlockedReason(effective, props.siteHome)}
            checkout={checkout} chords={cartChords} note={<CartNoteRow order={sale.order} onPress={() => setDetailsOpen(true)} />}
            position={viewState.position} onPositionChange={position => setViewState({ ...viewState, position })}
            // v2 cart/tabs.tsx: the count toggles the list (:352); a tab press (:280-284) and + (:438-445) close it.
            openOrders={<OpenOrderTabs parked={parked} current={sale.order} currentOpenedAt={currentOpenedAt} currency={currency} locale={props.locale}
              onSelect={id => { setListOpen(false); return resume(id); }} onNew={() => { setListOpen(false); return park(); }} onError={sayAtTill}
              onOpenList={() => setListOpen(open => !open)} listOpen={listOpen} compact={phoneLayout} switching={resuming} />}
            openOrdersList={<OpenOrdersList parked={parked} current={sale.order} currentOpenedAt={currentOpenedAt} currency={currency} locale={props.locale}
              onSelect={resume} onClose={() => setListOpen(false)} onError={sayAtTill} leaving={!listOpen} />} listOpen={listOpen} />
          <OrderDetailsSheet open={detailsOpen} onOpenChange={setDetailsOpen} side={viewState.position}
            note={sale.order.note} onNoteChange={sale.setNote} onVoid={voidOffered ? voiding.voidSale : undefined}
            onPrint={sale.order.lineItems.length ? () => setBillOpen(true) : undefined}
            taxExempt={{ sale, canEdit: selling.canEditTaxes }} customFields={{ sale, orderCreate }} />
          <OpenSaleReceipt open={billOpen} onClose={() => setBillOpen(false)} side={viewState.position} order={sale.order}
            config={{ storeName: props.storeName, cashier: props.cashierName, registerName: register?.registerName ?? undefined }} />
        </>
      ) : sale.stage.kind === 'tender' ? split ? <>
        {/* v2's wide checkout (checkout-body-view.tsx): the cart column stills to the order's lines over the ledger. */}
        <CheckoutIdentity order={sale.order} openedAt={currentOpenedAt} zone={zone} />
        <CheckoutOrderLines order={sale.order} methods={splitTender.methods} picker={cancelling ? undefined : splitTender.picker}
          taxLabel={taxLabel} taxDisplay={props.storeTax?.taxTotalDisplay} couponDiscountMinor={couponDiscountMinor}
          coupons={couponsOffered && props.couponCollections ? <CouponRows sale={sale} removable={false} /> : undefined} />
        {/* As tall as its content, scrolling when a short window has less room (v2 tender-checkout.tsx); only `style` beats the web ScrollView's own grow. */}
        <ScrollView testID="checkout-ledger-scroll" style={{ flexGrow: 0, flexShrink: 1 }}>
          <LedgerPane closing order={sale.order} methods={splitTender.methods} recordedOffline={offlineLegs.ids}
            onRemove={!outbox.enabled || cancelling || sale.saving ? undefined : id => { void removeLeg(id); }} />
        </ScrollView>
      </> : null : sale.stage.kind === 'receipt' ? (() => {
        const orderId = sale.stage.posOrder.id;
        const receiptOrder = (outbox.enabled && outbox.recent.find(o => o.id === orderId)) || sale.stage.posOrder;
        const { addresses, ...finished } = sale.stage.order;
        const customer = receiptOrder.customer && { ...receiptOrder.customer, name: receiptOrder.customer.name ?? '' };
        const receiptCoupons = sale.stage.order.display.coupons ?? [], receiptCurrency = sale.stage.order.currency;
        const doneLabel = receiptSettings.autoPrint ? 'Print receipt · New sale' : 'New sale';
        // The store's own template (v2's receipt screen) when one renders on the web; the built-in receipt otherwise.
        const templateId = receiptTemplateIdFor(templatePick, orderId);
        const storeHtml = Platform.OS === 'web' ? renderedStoreReceipt(storeTemplates, { kind: 'pos', order: receiptOrder }, {
          config: { storeName: props.storeName, cashier: props.cashierName, registerName: register?.registerName ?? undefined },
          pricesIncludeTax: saleSettings.pricesIncludeTax,
          store: { ...receiptStoreTax(props.storeTax && { ...props.storeTax, calcTaxes: saleSettings.taxBasedOn !== undefined }),
            ...(zone ? { timezone: zone } : {}) },
        }, templateId) : null;
        const shownTemplate = storeTemplates.status === 'ready' ? pickReceiptTemplate(storeTemplates.templates, templateId) : null;
        // v2 previews and prints at the shown template's paper (use-receipt-document.ts:214-220); the built-in receipt at 80 mm.
        const paperWidth = receiptPaperWidth(storeHtml !== null ? shownTemplate : null);
        return (
        <>
          <ReceiptPaidMoment posOrder={receiptOrder} locale={props.locale} held={held} onClose={sale.newSale} />
          {/* v2's Template row sits above the paper, outside the zoom and the print (receipt-body.tsx:84-98). */}
          {storeHtml !== null && storeTemplates.status === 'ready' && shownTemplate ? <ReceiptTemplateRow
            templates={storeTemplates.templates} selectedId={shownTemplate.id} onSelect={id => setTemplatePick({ orderId, id })} /> : null}
          <ReceiptZoom paperWidth={paperWidth} above={<ReceiptTotalsNotice order={receiptOrder} orders={outboxOrders} canSave={canSyncOrder(receiptOrder)} />}>
          <ReceiptPrintSheet orderId={orderId} paperWidth={paperWidth} autoPrint={receiptSettings.autoPrint} printAgain={storeHtml === null}
            ready={storeTemplates.status !== 'loading' && (storeHtml === null || frameLoaded === orderId)}
            onAttempted={attempted} onAutoPrinted={receiptSettings.autoShow ? undefined : sale.newSale}>
          <ReceiptStoreLine posOrder={receiptOrder} />
          {storeHtml !== null ? <StoreReceipt html={storeHtml} paper={paperWidth} doneLabel={doneLabel} onDone={sale.newSale} held={held} printed={printCount > 0}
            onLoad={() => setFrameLoaded(orderId)} /> : <>
          {/* The sale's own currency (the till's, so a no-op today), by the same rule as the Orders screen's receipt. */}
          <StoreMoneyFor currency={receiptCurrency}><Receipt order={{ ...finished, customer }} posOrder={receiptOrder} store={{ name: props.storeName }}
            formatDate={zone ? iso => formatPrintedAt(new Date(iso), zone) : undefined}
            cashier={props.cashierName} registerId={REGISTER_ID}
            {...(held ? { actions: <>
              {/* The library's own New sale has no disabled state, so both of its buttons are drawn here while the exits wait. */}
              <Button variant="outline" onPress={() => { printReceipt(); }}><Text>Print receipt</Text></Button>
              <Button disabled aria-busy><Text>{doneLabel}</Text></Button>
            </> } : { newSale: sale.newSale, doneLabel })} /></StoreMoneyFor>
          {receiptCoupons.length ? (
            <View testID="receipt-coupons" className="gap-1 py-2">
              {receiptCoupons.map(coupon => (
                <View key={coupon.code} className="flex-row justify-between">
                  <Text>{`Coupon ${coupon.code}`}</Text>
                  <Text>{`-${formatMoney({ amount: coupon.amountMinor, currency: receiptCurrency }) ?? plainMoney({ amount: coupon.amountMinor, currency: receiptCurrency })}`}</Text>
                </View>
              ))}
            </View>
          ) : null}
          <ReceiptIdentity identity={buildReceiptIdentity({
            posOrder: receiptOrder,
            register: register?.boundRegisterId && register.registerName ? { id: register.boundRegisterId, name: register.registerName } : null,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            copies: printCount,
          })} />
          </>}
          <ReceiptNotSent order={receiptOrder} />
          </ReceiptPrintSheet>
          </ReceiptZoom>
          {outbox.enabled ? <ReceiptSyncOrder posOrder={receiptOrder} storageRefuses={() => storage.refuses(SENDING_A_SALE)} onRequeue={ids => (outbox.enabled ? outbox.requeue(ids) : Promise.resolve(0))} /> : null}
          {mailer && receiptEmails && outbox.enabled && !isNeverStored(receiptOrder) ? <ReceiptEmail collection={receiptEmails}
            orderId={sale.stage.posOrder.id} defaultEmail={receiptOrder.customer?.email ?? ''}
            localOnly={!receiptOrder.serverRefs?.orderId} /> : null}
          {mailer && props.receiptEmailsMissing && outbox.enabled && !isNeverStored(receiptOrder) ? <ReceiptEmailsOff /> : null}
        </>
        );
      })() : null}
      {payShown ? null : syncLine}
      <CartDrawn onChange={setCartDrawn} />
    </View>
  );

  const cart = (
    <View className="flex-1">
      <RegisterControls currency={currency} storeName={props.storeName} locale={props.locale} cartEmpty={cartEmpty}
        panelOpen={registerPanelOpen} onPanelOpenChange={setRegisterPanelOpen} openCarts={openCarts} orders={outboxOrders} closureDenied={closureDenied}>{cartPane}</RegisterControls>
      <KeyboardShortcutsSheet open={shortcutsOpen} onOpenChange={setShortcutsOpen} enabled={shortcuts} />
    </View>
  );

  const multiTender = outbox.enabled && props.multiplePayments === true && sale.stage.kind === 'tender';
  useWedgeScanner(onTenderScan, props.scanActive !== false && multiTender && split);
  const shown = liveWidth ?? viewState.width;
  const cartFirst = viewState.position === 'right';
  // One tree for both layouts, so a window that crosses the two-pane width draws neither pane anew (#907): a pane keeps its
  // key and its place in the row, since React moving a DOM element takes the focus out of it.
  // v2's phone till (apps/main/app/(app)/(drawer)/(pos)/(columns)/index.tsx): both panes stay mounted and the hidden
  // one is display none, so the products pane's barcode scanning keeps working on the Cart tab (v2 #1438). Parked
  // carts are reached through the cart's open-order strip.
  const active = cartOpen ? 'cart' : 'products';
  const hidden = { display: 'none' as const };
  const paneStyle = (pane: 'products' | 'cart') => split
    ? { flexGrow: pane === 'products' ? shown : 100 - shown, flexShrink: 1, flexBasis: 0 }
    : active === pane ? undefined : hidden;
  // v2 keeps no inset on the products column's edge facing the cart (pos-columns.tsx `GroundInnerEdge`, lib/ground.ts:
  // 84-110 INNER_RIGHT/INNER_LEFT `pr-0`/`pl-0`): the handle is that gutter, so the column's 12 px bleeds under it.
  const productsPanel = split && tendering ? null : <View key="products" testID={split ? 'pos-products-panel' : 'pos-pane-products'}
    className={split ? undefined : 'flex-1'} style={paneStyle('products')}>
    <View testID={split ? 'pos-products-bleed' : undefined} className={!split ? 'flex-1' : `flex-1 ${cartFirst ? '-ml-3' : '-mr-3'}`}>{browse}</View></View>;
  // The checkout has its own place in both layouts, so a width change keeps the payment being typed and its focus (#907).
  // With the tabs it goes while the register draws its own card: the offline question lives outside the pane and could still take.
  const checkoutPanel = tendering && (split || cartDrawn) ? <View key="checkout" testID={split ? 'pos-products-panel' : 'pos-pane-cart'}
    className={split ? undefined : 'flex-1'} style={paneStyle(split ? 'products' : 'cart')}>
    <View testID={payShown ? 'cart-pane' : undefined} className="flex-1 bg-card p-2">
      {payShown && messageLine ? <Text>{messageLine}</Text> : null}
      {checkoutColumn}
      {payShown ? syncLine : null}
    </View>
  </View> : null;
  // In two columns the bar heads the cart column on whichever side the cart sits, as v2's goes with its cart, on the cart's surface.
  const cartPanel = <View key="cart" testID={split ? 'pos-cart-panel' : payShown ? undefined : 'pos-pane-cart'} style={payShown ? hidden : paneStyle('cart')}
    className={split ? `${cartFirst ? 'border-r' : 'border-l'} border-border bg-card` : 'flex-1'}>{split ? bar : null}{cart}</View>;
  const handle = split ? <PanelResizeHandle key="handle" width={shown} position={viewState.position}
    groupWidth={groupWidth} onResize={setLiveWidth}
    onCommit={w => { setViewState({ ...viewState, width: w }); setLiveWidth(null); }} /> : null;
  return (
    <View className={split ? 'flex-1 bg-bg bg-background' : 'flex-1 bg-background'}>
      {/* With the tabs, one bar over both, as v2's phone till draws RegisterBar on the Products tab (apps/main/components/
          pos-products-pane.tsx) and as the Cart tab's first row (cart/index.tsx). */}
      {split ? null : bar}
      {/* Measured with the tabs too: react-native-web observes only a view that had its onLayout when it was first drawn. */}
      <View className="flex-1 flex-row" onLayout={event => setGroupWidth(event.nativeEvent.layout.width)}>
        {cartFirst ? [cartPanel, handle, productsPanel, checkoutPanel] : [productsPanel, checkoutPanel, handle, cartPanel]}
      </View>
      {/* A restore adds its lines one render at a time: no cart is settled until the last is back. */}
      {split ? null : <PosPhoneTabBar active={active} onSelect={tab => setCartOpen(tab === 'cart')} cartId={cartRestore.restoring ? undefined : sale.order.id}
        cartCount={sale.order.lineItems.reduce((sum, line) => sum + line.quantity, 0)} />}
    </View>
  );
}
