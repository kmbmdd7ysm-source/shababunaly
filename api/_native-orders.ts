import { products as previewProducts } from './_store-products.js';
import { pendingYouthSizes } from './_catalog-publication.js';
import { basketballReferences } from './_basketball-products.js';
import { compressionReferences } from './_compression-products.js';
import { psdReferences } from './_psd-products.js';
import { readBlobJson } from './_blob-store.js';
import { orderPath, userOrderIndexPath } from './_customer-session.js';
import {
  configured,
  identity,
  numberPattern,
  object,
  store,
  verifiedOrder,
  type Request,
} from './_store.js';

// Explicit listings are checked at checkout and need no preview SKU request.
const products = [
  ...previewProducts,
  ...psdReferences,
  ...compressionReferences,
  ...basketballReferences,
];
type Row = Record<string, unknown>;
// The slug and revision are customer expectations, never proof of price or stock.
// Center Vision matches all three identifiers and the revision under lock before
// posting. Forward the original identity on retries, including after withdrawal.
function publishedIdentity(line: Row) {
  const id = line.productId;
  const slug = line.slug;
  if (
    typeof id !== 'string' ||
    !/^cv-[\w.-]{1,157}$/.test(id) ||
    typeof slug !== 'string' ||
    slug.length > 160 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    typeof line.variantId !== 'string' ||
    !line.variantId.startsWith(id + ':') ||
    !Number.isSafeInteger(line.productRevision) ||
    Number(line.productRevision) < 1
  ) {
    throw new Error('invalid_product');
  }
  const sku = line.variantId.slice(id.length + 1);
  if (
    !/^[a-z0-9][a-z0-9_.-]{2,79}$/i.test(sku) ||
    products.some((p) => p.slug === slug || p.skus.includes(sku))
  )
    throw new Error('invalid_product');
  return { id, slug, skus: [sku], retailAvailable: true, reservationAvailable: false };
}

export async function createNativeOrder(req: Request, body: Row) {
  const { session, principal } = identity(req, body);
  const email = String(body.email ?? '')
    .trim()
    .toLowerCase();
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50)
    throw new Error('invalid_items');
  const items = body.items.map((raw) => {
    const line = object(raw);
    const reference = products.find((p) => p.id === line.productId);
    const product = reference ?? publishedIdentity(line);
    const sku = product.skus.find((value) => product.id + ':' + value === line.variantId);
    const mode = line.purchaseMode;
    if (
      !sku ||
      pendingYouthSizes(product.slug) ||
      (mode !== 'retail' && mode !== 'wholesale') ||
      (mode === 'retail' && product.retailAvailable === false) ||
      // The backend verifies the published variant's live wholesale price and
      // minimum inside the transaction, including repeated lines for one SKU.
      !Number.isSafeInteger(line.quantity) ||
      !Number.isSafeInteger(line.priceMinor)
    )
      throw new Error('invalid_items');
    return {
      sku,
      slug: product.slug,
      productId: product.id,
      ...(!reference ? { productRevision: line.productRevision } : {}),
      quantity: line.quantity,
      mode,
      priceMinor: line.priceMinor,
      // The store validates the selected fulfilment mode against the current SKU.
      preorder:
        typeof line.preorder === 'boolean' ? line.preorder : product.reservationAvailable === true,
    };
  });
  if (typeof body.paymentMethod !== 'string') throw new Error('invalid_order');
  const shipping = object(body.shipping);
  const country = typeof shipping.country === 'string' ? shipping.country.toUpperCase() : '';
  if (
    !/^[A-Z]{2}$/.test(country) ||
    (country !== 'LY' &&
      ['cash', 'cash_deposit', 'bank_transfer', 'gift'].includes(body.paymentMethod))
  )
    throw new Error('invalid_country');
  const result = await store('checkout', {
    principal,
    channelRevision: body.channelRevision,
    giftCode: body.giftCode,
    giftExpectedDebit: body.giftExpectedDebit,
    giftExpectedDiscount: body.giftExpectedDiscount,
    requestId: body.idempotencyKey,
    policyVersion: body.policyVersion ?? 1,
    email,
    customer: shipping.customer,
    shipping: { ...shipping, country },
    currency: shipping.displayCurrency,
    method: country === 'LY' ? body.paymentMethod : 'pending',
    plan: shipping.paymentPlan,
    items,
  });
  const order = verifiedOrder(result.order);
  if (order.customer_email !== email || typeof result.duplicate !== 'boolean')
    throw new Error('invalid_store_response');
  return { session, order, duplicate: result.duplicate };
}

export async function readLegacyOrder(number: string): Promise<Row | null> {
  if (!numberPattern.test(number) || !process.env.BLOB_READ_WRITE_TOKEN) return null;
  return (await readBlobJson<Row>(orderPath(number))).value || null;
}
export async function readNativeOrder(orderNumber: unknown): Promise<Row | null> {
  const number = String(orderNumber ?? '')
    .trim()
    .toUpperCase();
  if (!numberPattern.test(number)) return null;
  if (configured()) {
    const result = await store('order', { number });
    if (result.order !== null) return verifiedOrder(result.order, number);
  }
  return readLegacyOrder(number);
}

// The original index is newest first. Keep a fixed high-water mark while paging
// backward through legacy records, even when another reader prepends an entry.
export async function legacyHistory(userId: string, page: number, snapshot?: number) {
  const { value } = await readBlobJson<string[]>(userOrderIndexPath(userId));
  const ids = Array.isArray(value) ? value : [];
  const total = Math.min(snapshot ?? ids.length, ids.length);
  const start = ids.length - total + (page - 1) * 20;
  const rows = await Promise.allSettled(ids.slice(start, start + 20).map(readLegacyOrder));
  const orders = rows.flatMap((r) =>
    r.status === 'fulfilled' && r.value?.user_id === userId ? [r.value] : [],
  );
  return { orders, snapshot: total, page, total, unavailable: rows.length - orders.length };
}
