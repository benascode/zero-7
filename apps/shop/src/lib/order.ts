import { isError, shopApi, ShopApiError } from './vendure';

/** Cart, checkout and orders (Vendure shop API, shop channel). */

export interface OrderLine {
  id: string;
  quantity: number;
  linePriceWithTax: number;
  unitPriceWithTax: number;
  productName: string;
  variantName: string;
  slug: string;
  image: string | null;
}

export interface Order {
  id: string;
  code: string;
  state: string;
  active: boolean;
  totalQuantity: number;
  subTotalWithTax: number;
  shippingWithTax: number;
  totalWithTax: number;
  taxSummary: { taxRate: number; taxTotal: number }[];
  customer: { firstName: string; lastName: string; emailAddress: string } | null;
  shippingLines: { shippingMethod: { id: string; name: string } }[];
  payments: { method: string; state: string }[];
  orderPlacedAt: string | null;
  lines: OrderLine[];
}

const ORDER_FIELDS = `
  id code state active totalQuantity subTotalWithTax shippingWithTax totalWithTax orderPlacedAt
  taxSummary { taxRate taxTotal }
  customer { firstName lastName emailAddress }
  shippingLines { shippingMethod { id name } }
  payments { method state }
  lines {
    id quantity proratedLinePriceWithTax proratedUnitPriceWithTax
    featuredAsset { preview }
    productVariant { name product { name slug } }
  }`;

interface RawOrder extends Omit<Order, 'lines'> {
  lines: {
    id: string;
    quantity: number;
    proratedLinePriceWithTax: number;
    proratedUnitPriceWithTax: number;
    featuredAsset: { preview: string } | null;
    productVariant: { name: string; product: { name: string; slug: string } };
  }[];
}

function toOrder(o: RawOrder): Order {
  return {
    ...o,
    lines: o.lines.map((l) => ({
      id: l.id,
      quantity: l.quantity,
      // Including all discounts, so the lines add up to the subtotal.
      linePriceWithTax: l.proratedLinePriceWithTax,
      unitPriceWithTax: l.proratedUnitPriceWithTax,
      productName: l.productVariant.product.name,
      variantName: l.productVariant.name,
      slug: l.productVariant.product.slug,
      image: l.featuredAsset ? `${l.featuredAsset.preview}?preset=thumb` : null,
    })),
  };
}

/** Mutation results are an Order or an ErrorResult: errors become exceptions. */
function orderOf(result: unknown): Order {
  if (isError(result)) throw new ShopApiError(result.message ?? result.errorCode, result.errorCode);
  return toOrder(result as RawOrder);
}

export async function activeOrder(locale?: string): Promise<Order | null> {
  const data = await shopApi<{ activeOrder: RawOrder | null }>(
    `query ActiveOrder { activeOrder { ${ORDER_FIELDS} } }`,
    {},
    locale,
  );
  return data.activeOrder ? toOrder(data.activeOrder) : null;
}

export async function orderByCode(code: string, locale?: string): Promise<Order | null> {
  const data = await shopApi<{ orderByCode: RawOrder | null }>(
    `query OrderByCode($code: String!) { orderByCode(code: $code) { ${ORDER_FIELDS} } }`,
    { code },
    locale,
  );
  return data.orderByCode ? toOrder(data.orderByCode) : null;
}

const RESULT = (fields: string) =>
  `{ __typename ... on Order { ${fields} } ... on ErrorResult { errorCode message } }`;

export async function addItem(variantId: string, quantity: number): Promise<Order> {
  const data = await shopApi<{ addItemToOrder: unknown }>(
    `mutation Add($id: ID!, $qty: Int!) { addItemToOrder(productVariantId: $id, quantity: $qty) ${RESULT(ORDER_FIELDS)} }`,
    { id: variantId, qty: quantity },
  );
  return orderOf(data.addItemToOrder);
}

export async function adjustLine(lineId: string, quantity: number): Promise<Order> {
  const data = await shopApi<{ result: unknown }>(
    quantity > 0
      ? `mutation Adjust($id: ID!, $qty: Int!) { result: adjustOrderLine(orderLineId: $id, quantity: $qty) ${RESULT(ORDER_FIELDS)} }`
      : `mutation Remove($id: ID!) { result: removeOrderLine(orderLineId: $id) ${RESULT(ORDER_FIELDS)} }`,
    quantity > 0 ? { id: lineId, qty: quantity } : { id: lineId },
  );
  return orderOf(data.result);
}

/** Back to the cart state so lines can change after the checkout began. */
export async function reopenForChanges(order: Order | null): Promise<void> {
  if (order?.state === 'ArrangingPayment') await transition('AddingItems');
}

export async function transition(state: 'AddingItems' | 'ArrangingPayment'): Promise<Order> {
  const data = await shopApi<{ result: unknown }>(
    `mutation T($state: String!) { result: transitionOrderToState(state: $state) ${RESULT(ORDER_FIELDS)} }`,
    { state },
  );
  return orderOf(data.result);
}

export async function setCustomer(input: {
  emailAddress: string;
  firstName: string;
  lastName: string;
  phoneNumber?: string;
}): Promise<Order> {
  const data = await shopApi<{ result: unknown }>(
    `mutation C($input: CreateCustomerInput!) { result: setCustomerForOrder(input: $input) ${RESULT(ORDER_FIELDS)} }`,
    { input },
  );
  return orderOf(data.result);
}

export async function shippingMethods(locale: string) {
  const data = await shopApi<{
    eligibleShippingMethods: {
      id: string;
      name: string;
      description: string;
      priceWithTax: number;
    }[];
  }>(`query { eligibleShippingMethods { id name description priceWithTax } }`, {}, locale);
  return data.eligibleShippingMethods;
}

export async function setShipping(methodId: string): Promise<Order> {
  const data = await shopApi<{ result: unknown }>(
    `mutation S($id: [ID!]!) { result: setOrderShippingMethod(shippingMethodId: $id) ${RESULT(ORDER_FIELDS)} }`,
    { id: [methodId] },
  );
  return orderOf(data.result);
}

export async function paymentMethods(locale: string) {
  const data = await shopApi<{
    eligiblePaymentMethods: { code: string; name: string; isEligible: boolean }[];
  }>(`query { eligiblePaymentMethods { code name isEligible } }`, {}, locale);
  return data.eligiblePaymentMethods.filter((m) => m.isEligible);
}

/** Pays the order; `locale` is the order language (confirmation e-mail). */
/** Reason the Stripe handler gives for a payment Stripe has not finished yet. */
const PAYMENT_PROCESSING = 'payment is still processing';

export async function addPayment(
  method: string,
  metadata: Record<string, unknown>,
  locale: string,
): Promise<Order> {
  const data = await shopApi<{ result: unknown }>(
    `mutation P($input: PaymentInput!) { result: addPaymentToOrder(input: $input) { __typename
       ... on Order { ${ORDER_FIELDS} } ... on ErrorResult { errorCode message }
       ... on PaymentDeclinedError { paymentErrorMessage } } }`,
    { input: { method, metadata } },
    locale,
  );
  const r = data.result as { errorCode?: string; paymentErrorMessage?: string };
  // Still processing at Stripe (e.g. TWINT): the webhook completes the order later.
  if (r.errorCode === 'PAYMENT_DECLINED_ERROR' && r.paymentErrorMessage === PAYMENT_PROCESSING) {
    throw new ShopApiError(PAYMENT_PROCESSING, 'PAYMENT_PROCESSING');
  }
  return orderOf(data.result);
}

/** The intent carries the order language for an order the webhook completes. */
export async function stripeClientSecret(locale: string): Promise<string> {
  try {
    const data = await shopApi<{ createStripePaymentIntent: string }>(
      `mutation { createStripePaymentIntent }`,
      {},
      locale,
    );
    return data.createStripePaymentIntent;
  } catch (err) {
    // Paid already (webhook pending): no second payment to offer.
    if (err instanceof ShopApiError && err.message === PAYMENT_PROCESSING) {
      throw new ShopApiError(PAYMENT_PROCESSING, 'PAYMENT_PROCESSING');
    }
    throw err;
  }
}
