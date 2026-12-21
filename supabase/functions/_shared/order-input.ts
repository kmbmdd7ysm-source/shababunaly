const METHODS = new Set([
  'cash_on_delivery',
  'cash',
  'bank_transfer',
  'online',
  'online_card',
  'libyan_bank_card',
]);
const MODES = new Set(['retail', 'wholesale', 'custom']);

type Item = { productId: string; variantId: string; quantity: number; purchaseMode?: string };
type OrderInput = {
  idempotencyKey: string;
  currency: 'USD';
  paymentMethod: string;
  shipping: Record<string, unknown>;
  items: Item[];
  email?: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
function validItem(value: unknown): value is Item {
  return (
    record(value) &&
    text(value.productId, 80) &&
    text(value.variantId, 180) &&
    typeof value.quantity === 'number' &&
    Number.isInteger(value.quantity) &&
    value.quantity >= 1 &&
    value.quantity <= 999 &&
    (value.purchaseMode === undefined ||
      (typeof value.purchaseMode === 'string' && MODES.has(value.purchaseMode.toLowerCase())))
  );
}
export function validOrder(body: unknown, guest: boolean): body is OrderInput {
  if (
    !record(body) ||
    !text(body.idempotencyKey, 36) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.idempotencyKey) ||
    body.currency !== 'USD' ||
    typeof body.paymentMethod !== 'string' ||
    !METHODS.has(body.paymentMethod) ||
    !record(body.shipping) ||
    !text(body.shipping.country, 2) ||
    !/^[a-z]{2}$/i.test(body.shipping.country) ||
    !Array.isArray(body.items) ||
    !body.items.length ||
    body.items.length > 50 ||
    !body.items.every(validItem)
  )
    return false;
  return (
    !guest ||
    (text(body.email, 320) &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) &&
      text(body.shipping.firstName, 80) &&
      text(body.shipping.lastName, 80) &&
      text(body.shipping.line1, 180) &&
      text(body.shipping.city, 100))
  );
}
export function orderItems(items: Item[]) {
  return items.map(({ productId, variantId, quantity, purchaseMode }) => ({
    productId,
    variantId,
    quantity,
    purchaseMode: (purchaseMode ?? 'retail').toLowerCase(),
  }));
}
