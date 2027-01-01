import type { CustomerAddress, CustomerTaxId, ProductTraits } from '@tallyui/core';
import type { Discount, Order, useSale } from '@tallyui/pos';
import type { RxCollection, RxJsonSchema } from 'rxdb';
import { catalogueEntries, CUSTOM_FACT_REFUSED } from '@tallyui/pos';
import { deepEqual } from 'rxdb/plugins/utils';

export interface ParkedLine {
  productId: string; variantId?: string; quantity: number; name: string; discounts: Discount[];
  sku?: string; picks?: Record<string, string>;
  price?: { unitMinor: number; regularMinor?: number; taxInclusive: boolean; typed?: true };
  custom?: { priceMinor: number; sku?: string; taxClass?: string; taxStatus: 'taxable' | 'none';
    virtual?: true; downloadable?: true };
}
export interface ParkedCharge {
  name: string; amountMinor: number; taxStatus: 'taxable' | 'none'; taxClass?: string;
  amountIncludesTax?: boolean;
}
export interface ParkedCart {
  id: string; parkedAt: string; lines: ParkedLine[]; orderDiscounts: Discount[]; itemCount: number; totalMinor: number;
  customer?: { id: string; name: string; email?: string; billing?: CustomerAddress; shipping?: CustomerAddress; taxIds?: CustomerTaxId[];
    /** The tax ids were typed on the sale; without `taxIds` they were removed for it. */
    taxIdSource?: 'sale' };
  fees?: Array<ParkedCharge & { percent?: number }>; shipping?: Array<ParkedCharge & { methodId?: string }>;
  /** Typed on the sale; `{}` is a customer whose addresses were cleared for it. */
  addresses?: { billing?: CustomerAddress; shipping?: CustomerAddress };
  /** The cashier took the tax off this sale. */
  taxExempt?: true;
  note?: string;
  /** The sale's custom fields, in their order. */
  meta?: Array<{ key: string; value: string }>;
  coupons?: string[];
  currency?: string;
}

export type ParkedCartCollection = RxCollection<ParkedCart>;
const addressSchema = { type: 'object', additionalProperties: false, properties: Object.fromEntries(['firstName', 'lastName',
  'company', 'address1', 'address2', 'city', 'state', 'postcode', 'country', 'phone', 'email'].map(key => [key, { type: 'string' }])) };
export const parkedCartSchema: RxJsonSchema<ParkedCart> = {
  version: 12, primaryKey: 'id', type: 'object',
  properties: {
    id: { type: 'string', maxLength: 64 },
    parkedAt: { type: 'string', maxLength: 32 },
    note: { type: 'string' },
    meta: { type: 'array', items: {
      type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'], additionalProperties: false,
    } },
    taxExempt: { type: 'boolean' },
    customer: {
      type: 'object', properties: {
        id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, billing: addressSchema, shipping: addressSchema,
        taxIds: { type: 'array', items: {
          type: 'object', properties: {
            type: { type: 'string' }, value: { type: 'string' }, country: { type: 'string' }, label: { type: 'string' },
          }, required: ['type', 'value'], additionalProperties: false,
        } },
        taxIdSource: { type: 'string' },
      }, required: ['id', 'name'], additionalProperties: false,
    },
    addresses: { type: 'object', properties: { billing: addressSchema, shipping: addressSchema }, additionalProperties: false },
    lines: { type: 'array', items: {
      type: 'object', properties: {
        productId: { type: 'string' }, variantId: { type: 'string' },
        quantity: { type: 'number' }, name: { type: 'string' },
        sku: { type: 'string' }, picks: { type: 'object', additionalProperties: { type: 'string' } },
        price: { type: 'object', properties: {
          unitMinor: { type: 'integer' }, regularMinor: { type: 'integer' }, taxInclusive: { type: 'boolean' }, typed: { type: 'boolean' },
        }, required: ['unitMinor', 'taxInclusive'], additionalProperties: false },
        custom: { type: 'object', properties: {
          priceMinor: { type: 'integer' }, sku: { type: 'string' }, taxClass: { type: 'string' },
          taxStatus: { type: 'string', enum: ['taxable', 'none'] },
          virtual: { type: 'boolean' }, downloadable: { type: 'boolean' },
        }, required: ['priceMinor', 'taxStatus'], additionalProperties: false },
        discounts: { type: 'array', items: {
          type: 'object', properties: {
            type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
            label: { type: 'string' }, couponCode: { type: 'string' },
          }, required: ['type', 'value'],
        } },
      }, required: ['productId', 'quantity', 'name', 'discounts'],
    } },
    fees: { type: 'array', items: {
      type: 'object', properties: {
        name: { type: 'string' }, amountMinor: { type: 'integer' }, taxClass: { type: 'string' },
        amountIncludesTax: { type: 'boolean' }, percent: { type: 'number' },
        taxStatus: { type: 'string', enum: ['taxable', 'none'] },
      }, required: ['name', 'amountMinor', 'taxStatus'],
    } },
    shipping: { type: 'array', items: {
      type: 'object', properties: {
        name: { type: 'string' }, amountMinor: { type: 'integer' }, taxClass: { type: 'string' }, methodId: { type: 'string' },
        amountIncludesTax: { type: 'boolean' },
        taxStatus: { type: 'string', enum: ['taxable', 'none'] },
      }, required: ['name', 'amountMinor', 'taxStatus'],
    } },
    orderDiscounts: { type: 'array', items: {
      type: 'object', properties: {
        type: { type: 'string', enum: ['percentage', 'fixed'] }, value: { type: 'number' },
        label: { type: 'string' }, couponCode: { type: 'string' },
      }, required: ['type', 'value'],
    } },
    coupons: { type: 'array', items: { type: 'string' } },
    currency: { type: 'string' },
    itemCount: { type: 'number' }, totalMinor: { type: 'integer' },
  },
  required: ['id', 'parkedAt', 'lines', 'orderDiscounts', 'itemCount', 'totalMinor'],
  indexes: ['parkedAt'],
};

// v0 carts have no customer, and they restore as guest carts.
// v1 carts have no charges or custom lines.
// v2 carts have no coupons.
// v3 customers have no addresses, and they restore taxed on the shop base.
// v4 carts have no currency and their catalogue lines no parked prices, and they restore at today's catalogue prices.
// v5 custom lines have no virtual or downloadable flag.
// v6 customers have no tax ids.
// v7 carts have no entered addresses.
// v8 customers have no taxIdSource: their tax ids are their own.
// v9 carts have no taxExempt, and they restore taxed.
// v10 carts have no custom fields.
// v11 catalogue lines have no typed mark, and restore as prices nobody typed.
export const parkedCartMigrationStrategies = { 1: (doc: any) => doc, 2: (doc: any) => doc, 3: (doc: any) => doc, 4: (doc: any) => doc, 5: (doc: any) => doc,
  6: (doc: any) => doc, 7: (doc: any) => doc, 8: (doc: any) => doc, 9: (doc: any) => doc, 10: (doc: any) => doc, 11: (doc: any) => doc, 12: (doc: any) => doc };

function discountFields({ type, value, label, couponCode }: Discount): Discount {
  return { type, value, ...(label !== undefined ? { label } : {}), ...(couponCode !== undefined ? { couponCode } : {}) };
}

// RxDB refuses undefined values.
const definedFields = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;

const parkedAddresses = ({ billing, shipping }: NonNullable<ParkedCart['addresses']>) =>
  ({ ...(billing ? { billing: definedFields(billing) } : {}), ...(shipping ? { shipping: definedFields(shipping) } : {}) });

function parkedCustomer({ id, name, email, billing, shipping, taxIds, taxIdSource }: NonNullable<Order['customer']>): NonNullable<ParkedCart['customer']> {
  return {
    id, name, ...(email ? { email } : {}),
    // Whole, as the sale holds them: order.create 8 sends every address field with taxAddress (#623).
    ...parkedAddresses({ billing, shipping }),
    // The ids (#626), and their taxIdSource only when they were typed on the sale: setCustomer sets 'customer' again by itself.
    ...(taxIds?.length ? { taxIds: taxIds.map(({ type, value, country, label }) => definedFields({ type, value, country, label })) } : {}),
    ...(taxIdSource === 'sale' ? { taxIdSource } : {}),
  };
}

// The id of a stored copy carries the order it was made of, so that naming it needs no new field and no schema change.
export const copyId = (orderId: string) => `${orderId}~${crypto.randomUUID().slice(0, 8)}`;
/** The order the copy was made of; undefined for a cart whose id names none. */
export const copiedOrderId = (id: string) => id.includes('~') ? id.slice(0, id.indexOf('~')) : undefined;

/** Both hold the same sale, apart from the id, the parking time and the figures that follow from the rest. */
export function sameSale(a: ParkedCart, b: ParkedCart): boolean {
  const [one, other] = [a, b].map(({ id: _id, parkedAt: _at, totalMinor: _total, itemCount: _count, ...content }) =>
    JSON.parse(JSON.stringify(content))); // drops the undefined fields
  return deepEqual(one, other);
}

// A cart keeps its first parking time as its place in the strip (v2 sorts open orders by date_created).
export function parkCart(order: Order, now = new Date(), openedAt?: string): ParkedCart {
  const { fees, shipping } = order.exemptedFrom ?? order; // An exempt order's charges have lost their tax: the cart keeps them as entered.
  return {
    id: copyId(order.id), parkedAt: openedAt ?? now.toISOString(),
    ...(order.customer ? { customer: parkedCustomer(order.customer) } : {}),
    ...(order.addresses && order.addressSource === 'entered' ? { addresses: parkedAddresses(order.addresses) } : {}),
    ...(order.taxExempt ? { taxExempt: true as const } : {}),
    ...(order.note ? { note: order.note } : {}),
    ...(order.meta?.length ? { meta: order.meta.map(({ key, value }) => ({ key, value })) } : {}),
    lines: order.lineItems.map(({ productId, variantId, quantity, name, discounts, custom, unitPriceMinor, sku, taxClass, taxStatus,
      regularUnitPriceMinor, taxInclusive, typedPrice, anyAttributes, attributes, virtual, downloadable }) => ({
      productId, ...(custom ? { custom: {
        priceMinor: unitPriceMinor, taxStatus: taxStatus ?? 'taxable',
        ...(sku ? { sku } : {}), ...(taxClass !== undefined ? { taxClass } : {}),
        ...(virtual === true ? { virtual } : {}), ...(downloadable === true ? { downloadable } : {}),
      } } : {
        ...(variantId !== undefined ? { variantId } : {}), ...(sku ? { sku } : {}),
        price: { unitMinor: unitPriceMinor, taxInclusive, ...(regularUnitPriceMinor !== undefined ? { regularMinor: regularUnitPriceMinor } : {}), ...(typedPrice ? { typed: true } : {}) },
        ...(anyAttributes?.length ? { picks: Object.fromEntries(anyAttributes.map(key => [key, attributes![key]])) } : {}),
      }), quantity, name, discounts: discounts.map(discountFields),
    })),
    ...(fees?.length ? { fees: fees.map(({ name, amountMinor, taxStatus, taxClass, percent, amountIncludesTax }) => ({
      name, amountMinor, taxStatus, ...(taxClass !== undefined ? { taxClass } : {}),
      ...(percent !== undefined ? { percent } : {}),
      ...(amountIncludesTax !== undefined && amountIncludesTax !== order.pricesIncludeTax ? { amountIncludesTax } : {}),
    })) } : {}),
    ...(shipping?.length ? { shipping: shipping.map(({ name, amountMinor, taxStatus, taxClass, methodId, amountIncludesTax }) => ({
      name, amountMinor, taxStatus, ...(taxClass !== undefined ? { taxClass } : {}), ...(methodId !== undefined ? { methodId } : {}),
      ...(amountIncludesTax !== undefined && amountIncludesTax !== order.pricesIncludeTax ? { amountIncludesTax } : {}),
    })) } : {}),
    orderDiscounts: order.discounts.map(discountFields),
    ...(order.coupons?.length ? { coupons: order.coupons.map(coupon => coupon.code) } : {}),
    itemCount: order.lineItems.reduce((count, line) => count + line.quantity, 0),
    totalMinor: order.totalMinor,
    currency: order.currency,
  };
}

type RestoreSale = Pick<ReturnType<typeof useSale>, 'add' | 'addCustomLine' | 'addFee' | 'addShipping' | 'setQuantity' | 'applyDiscount' |
  'order' | 'error' | 'setCustomer' | 'setUnitPrice' | 'updateLine' | 'setNote' |
  'capabilities' | 'removal' | 'remove' | 'restore' | 'setAddresses' | 'setTaxIds' | 'setTaxExempt' | 'setMeta'>;

// Start with an empty sale; after each yield, pass the sale from the next order render to next(sale).
export function* restoreCart(
  sale: RestoreSale, parked: ParkedCart, products: any[], traits: ProductTraits<any>, currency: string,
): Generator<void, string[], RestoreSale> {
  const problems: string[] = [];
  // Tax ids typed on the sale come back with setTaxIds, after the last setCustomer. Given to setCustomer they would count as the
  // customer's own, and setTaxIds changes nothing for a list the sale has: the store would put the profile's ids on the order.
  const typedIds = parked.customer?.taxIdSource === 'sale' ? parked.customer.taxIds ?? [] : undefined;
  if (parked.customer && typedIds) {
    const { taxIds: _taxIds, taxIdSource: _taxIdSource, ...customer } = parked.customer;
    parked = { ...parked, customer };
  }
  // A parked price is a number in the parked currency, so it means nothing in another one.
  const currencyChanged = parked.currency !== undefined && parked.currency !== currency;
  if (currencyChanged && parked.lines.some(line => line.price)) {
    problems.push("The store's currency has changed since this sale was parked: products are at today's prices.");
  }
  const refusal = () => {
    const reason = sale.error ?? 'choose the customer again.';
    return reason.endsWith('.') ? reason : `${reason}.`;
  };
  sale.setCustomer(parked.customer ?? null);
  // A customer whose addresses change the tax context rebuilds the sale's builder; add lines after that render (#623).
  if (parked.customer) sale = yield;
  const { customer } = sale.order;
  const customerRefused = parked.customer && (customer?.id !== parked.customer.id || (customer.email ?? '') !== (parked.customer.email ?? ''));
  if (parked.customer && customerRefused) {
    problems.push(`${parked.customer.name} was refused: ${refusal()}`);
    // A refusal leaves the till's default customer on the new sale: the parked sale comes back as Guest instead.
    sale.setCustomer(null);
    sale = yield;
  }
  if (parked.note) sale.setNote(parked.note);
  const rename: { lineId: string; name: string }[] = [];
  for (const line of parked.lines) {
    if (line.custom) {
      const item = { name: line.name, quantity: line.quantity, ...line.custom };
      let added = sale.addCustomLine(item);
      if (added === CUSTOM_FACT_REFUSED) {
        added = sale.addCustomLine({ ...item, virtual: false, downloadable: false });
        // Below 5 counts as unread: a failed status read gives 3, and no store below 5 takes a custom item, so nothing is lost by
        // keeping the flags. addCustomLine refuses them, so the line goes off and back on with them, as the cart's Undo does it.
        const unread = (sale.capabilities?.orderCreate ?? 0) < 5;
        const removal = unread && typeof added !== 'string' ? sale.removal('line', added.id) : null;
        if (removal) {
          const { virtual, downloadable } = line.custom;
          sale.remove(removal.id);
          added = sale.restore({ ...removal, item: { ...removal.item, ...(virtual ? { virtual } : {}), ...(downloadable ? { downloadable } : {}) } }) ?? added;
        } else if (typeof added !== 'string') problems.push(`${line.name} is no longer marked virtual or downloadable: this store does not record it.`);
      }
      if (typeof added === 'string') { problems.push(`${line.name} was refused: ${added}.`); continue; }
      sale = yield;
      for (const discount of line.discounts) {
        const refused = sale.applyDiscount(added.id, discount);
        if (refused) problems.push(`Discount for ${line.name} was refused: ${refused}.`);
      }
      continue;
    }
    const product = products.find(doc => traits.getId(doc) === line.productId);
    if (!product) {
      problems.push(`${line.name} is no longer in the catalogue.`);
      continue;
    }
    const entry = catalogueEntries([product], traits, { currency }).find(entry => entry.variant.id === line.variantId);
    if (!entry) {
      problems.push(`${line.name} is no longer available.`);
      continue;
    }
    const added = sale.add(line.picks ? { ...entry, picks: line.picks } : entry, traits);
    if (typeof added === 'string') { problems.push(`${line.name} was refused: ${added}.`); continue; }
    sale = yield;
    const { lineId } = added;
    // A late default customer changes the builder under this line, and the order shows the line one render later.
    if (!sale.order.lineItems.some(item => item.id === lineId)) sale = yield;
    const item = sale.order.lineItems.find(item => item.id === lineId)!;
    // A zero-width space survives trim and keeps add from merging split lines until all are in, even at different prices.
    const repeated = parked.lines.some(other => other !== line && other.productId === line.productId && other.variantId === line.variantId);
    if (repeated) rename.push({ lineId, name: line.name });
    const name = repeated ? line.name + '\u200b' : line.name;
    if (name !== item.name) {
      const refused = sale.updateLine(lineId, { name });
      if (refused) problems.push(`Name for ${line.name} was refused: ${refused}.`);
    }
    if (line.sku !== undefined && line.sku !== item.sku) {
      const refused = sale.updateLine(lineId, { sku: line.sku });
      if (refused) problems.push(`SKU for ${line.name} was refused: ${refused}.`);
    }
    const price = currencyChanged ? undefined : line.price;
    if (price && price.taxInclusive !== item.taxInclusive) {
      problems.push(`${line.name} is at today's price: the store's tax setting has changed.`);
    } else if (price) {
      if (price.unitMinor !== item.unitPriceMinor) {
        const refused = sale.setUnitPrice(lineId, price.unitMinor, { typed: price.typed === true });
        if (refused) problems.push(`Price for ${line.name} was refused: ${refused}.`);
      }
      if (price.regularMinor !== item.regularUnitPriceMinor) {
        const refused = sale.updateLine(lineId, { regularUnitPriceMinor: price.regularMinor ?? null });
        if (refused) problems.push(`Price for ${line.name} was refused: ${refused}.`);
      }
    }
    if (line.quantity !== item.quantity) {
      const refused = sale.setQuantity(lineId, line.quantity);
      if (refused) problems.push(`Quantity for ${line.name} was refused: ${refused}.`);
    }
    for (const discount of line.discounts) {
      const refused = sale.applyDiscount(lineId, discount);
      if (refused) problems.push(`Discount for ${line.name} was refused: ${refused}.`);
    }
  }
  for (const { lineId, name } of rename) {
    const refused = sale.updateLine(lineId, { name });
    if (refused) problems.push(`Name for ${name} was refused: ${refused}.`);
  }
  for (const charge of parked.fees ?? []) {
    const refused = sale.addFee(charge);
    if (typeof refused === 'string') problems.push(`${charge.name} was refused: ${refused}.`);
  }
  for (const charge of parked.shipping ?? []) {
    const refused = sale.addShipping(charge);
    if (typeof refused === 'string') problems.push(`${charge.name} was refused: ${refused}.`);
  }
  for (const discount of parked.orderDiscounts) {
    const refused = sale.applyDiscount(null, discount);
    if (refused) problems.push(`Order discount was refused: ${refused}.`);
  }
  // The till's default customer can resolve late, and useSale then puts it on the sale that has no line yet. Setting the right
  // one can rebuild the builder, so its render comes before the coupons, which must be checked on the rebuilt one.
  // The whole customer is compared: the default can be the parked customer with other tax ids or another address (#626).
  const customerMeant = parked.customer && !customerRefused ? parked.customer : null;
  const customerDiffers = () => !deepEqual(sale.order.customer && parkedCustomer(sale.order.customer), customerMeant && parkedCustomer(customerMeant));
  if (customerDiffers()) {
    sale.setCustomer(customerMeant);
    sale = yield;
    if (customerDiffers()) problems.push(`${customerMeant ? `${customerMeant.name} was refused` : 'The customer could not be taken off this sale'}: ${refusal()}`);
  }
  if (typedIds && customerMeant && !customerDiffers()) {
    // Removed ids: an empty list changes nothing on a customer without ids, and the store would copy the profile's. So one is put
    // on and taken off, in one step: no render shows it.
    const placed = !typedIds.length && sale.setTaxIds([{ type: 'other', value: '-' }]);
    const back = (placed || typedIds.length > 0) && sale.setTaxIds(typedIds);
    if (!back) problems.push('The tax IDs on this sale could not be brought back. Enter them again with the address pin beside the customer.');
    // Put on but not taken off: the customer is set again, so the placeholder never reaches the store as their tax ID.
    if (placed && !back) sale.setCustomer(customerMeant);
    if (placed || back) sale = yield;
  }
  // Typed on the sale, not the customer's: they come back after the last setCustomer, which drops them, and without a refused customer.
  const typed = parked.addresses;
  if (typed && (typed.billing || typed.shipping || sale.order.customer)
    && !(sale.order.addressSource === 'entered' && deepEqual(sale.order.addresses, typed))) {
    if (sale.setAddresses(typed.billing, typed.shipping)) sale = yield;
    // Not refusal(): it reads sale.error of the render before this call.
    else problems.push('The address on this sale could not be brought back. Enter it again with the address pin beside the customer.');
  }
  // After the addresses, and before the caller's coupons: on a store that takes no coupon on an exempt sale, the coupon is the one
  // refused and named, not the exemption.
  if (parked.taxExempt) {
    if (sale.setTaxExempt(true)) sale = yield;
    else problems.push('This sale was tax exempt, and that could not be brought back. Turn on Tax exempt in Order details if the store still takes it.');
    if (sale.order.taxExempt && !sale.order.lineItems.length) problems.push('This sale is still tax exempt. Add a product, then turn it off in Order details if tax is due.');
  }
  // Whatever version the store takes: Order details says so when its orders carry none.
  for (const { key, value } of parked.meta ?? []) {
    if (!sale.setMeta(key, value)) problems.push(`The custom field ${key} could not be brought back.`);
  }
  return problems;
}
