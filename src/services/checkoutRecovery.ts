import { savePrivateSession, readPrivateSession } from './privateSession.ts';
import type { CartItem } from '../context/CartContext';
import { readScoped, writeScoped } from './sync/storage.ts';

export const checkoutOwner = (userId?: string | null) => (userId ? 'user:' + userId : 'guest');
const config = (line: CartItem) =>
  JSON.stringify([
    line.key,
    line.id,
    line.sku,
    line.purchaseMode,
    line.size,
    line.color,
    line.configuration,
    line.designId,
    line.designVersion,
    ...(line.productRevision ? [line.productRevision] : []),
  ]);
export function snapshotCart(items: CartItem[], owner: string, requestId: string) {
  return {
    owner,
    requestId,
    lines: items.map((line) => ({
      identity: line.lineId,
      configuration: config(line),
      quantity: line.quantity,
      revision: line.updatedAt,
    })),
  };
}
export type Snapshot = ReturnType<typeof snapshotCart>;
export function subtractConfirmed(
  items: CartItem[],
  snapshot: Snapshot,
  owner: string,
): CartItem[] {
  if (snapshot.owner !== owner) return items;
  return items.flatMap((line) => {
    const submitted = snapshot.lines.find(
      (x) => x.identity && x.identity === line.lineId && x.configuration === config(line),
    );
    if (!submitted || !Number.isSafeInteger(submitted.quantity) || submitted.quantity < 1)
      return [line];
    const quantity = line.quantity - submitted.quantity;
    return quantity <= 0 ? [] : [{ ...line, quantity, lineId: crypto.randomUUID() }];
  });
}
export function guestContext() {
  const key = 'shababuna-checkout-context';
  const id = sessionStorage.getItem(key) || crypto.randomUUID();
  sessionStorage.setItem(key, id);
  return id;
}
export async function prepareCheckout(items: CartItem[], owner: string, details: unknown) {
  const key = 'shababuna-checkout:' + owner;
  const bytes = new TextEncoder().encode(JSON.stringify([snapshotCart(items, owner, ''), details]));
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
  const prior = sessionStorage.getItem(key)?.split(':');
  const requestId = prior?.[0] === digest && prior[1] ? prior[1] : crypto.randomUUID();
  sessionStorage.setItem(key, digest + ':' + requestId);
  return snapshotCart(items, owner, requestId);
}

const storageKey = (owner: string) => 'shababuna-return:' + owner;
export function rememberCheckout(snapshot: Snapshot, number: string) {
  if (!/^SHB-\d{8}-\d{7}$/.test(number)) throw new Error('invalid_receipt_reference');
  return savePrivateSession(
    storageKey(snapshot.owner),
    JSON.stringify({
      owner: snapshot.owner,
      requestId: snapshot.requestId,
      lines: snapshot.lines,
      number,
    }),
  );
}
export async function pendingCheckout(
  owner: string,
): Promise<(Snapshot & { number: string }) | null> {
  try {
    const parsed = JSON.parse((await readPrivateSession(storageKey(owner))) || 'null');
    return parsed?.owner === owner &&
      /^SHB-\d{8}-\d{7}$/.test(parsed.number) &&
      Array.isArray(parsed.lines)
      ? parsed
      : null;
  } catch {
    return null;
  }
}
export function consumeReceipt(
  items: CartItem[],
  owner: string,
  snapshot: Snapshot,
  number: string,
) {
  if (snapshot.owner !== owner || !snapshot.requestId || !/^SHB-\d{8}-\d{7}$/.test(number))
    return items;
  const base = 'shababuna-receipt:' + snapshot.requestId;
  if (readScoped(base, owner, false)) return items;
  // Prefer preserving a cart over replaying a removal if durable storage is unavailable.
  if (!writeScoped(base, owner, true)) return items;
  sessionStorage.removeItem('shababuna-checkout:' + owner);
  return subtractConfirmed(items, snapshot, owner);
}
export type Outcome =
  | 'unknown'
  | 'cancelled'
  | 'paid'
  | 'received'
  | 'quote'
  | 'pending'
  | 'deposit'
  | 'processing'
  | 'failed';
export function outcome(data: Record<string, unknown>, number: string): Outcome {
  if (data.ok !== true || data.orderNumber !== number || !/^SHB-\d{8}-\d{7}$/.test(number))
    return 'unknown';
  if (data.orderStatus === 'cancelled' || data.paymentStatus === 'cancelled') return 'cancelled';
  if (data.paymentStatus === 'failed') return 'failed';
  if (data.quote === true) return 'quote';
  if (data.paymentStatus === 'processing') return 'processing';
  if (
    !['received', 'confirmed', 'processing', 'completed', 'awaiting_payment'].includes(
      String(data.orderStatus),
    )
  )
    return 'unknown';
  if (data.paymentStatus === 'paid') return 'paid';
  if (!['pending', 'unpaid', 'partially_paid'].includes(String(data.paymentStatus)))
    return 'unknown';
  if (
    ['cash', 'cash_deposit', 'bank_transfer'].includes(String(data.method)) &&
    ['received', 'confirmed'].includes(String(data.orderStatus))
  )
    return 'received';
  return data.plan === 'half' ? 'deposit' : 'pending';
}

export type CheckoutVerification = {
  state: Outcome;
  bank?: { bankPending: boolean; bankReference: string; bankStatus: string };
};

// A native session cookie may have changed in a different tab since submission.
// Check it again against the exact accepted request before revealing a receipt.
export async function verifyCheckoutDetails(
  pending: Pick<Snapshot, 'owner' | 'requestId'> & { number: string },
  accountId: string | null,
  signal?: AbortSignal,
): Promise<CheckoutVerification> {
  if (pending.owner !== checkoutOwner(accountId) || !pending.requestId) return { state: 'unknown' };
  try {
    const response = await fetch('/api/checkout-verification', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: signal ?? null,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderNumber: pending.number,
        requestId: pending.requestId,
        accountId,
        guestContext: accountId ? undefined : guestContext(),
      }),
    });
    if (!response.ok) return { state: 'unknown' };
    const data = await response.json();
    const state = signal?.aborted ? 'unknown' : outcome(data, pending.number);
    if (
      state === 'unknown' ||
      data.method !== 'bank_transfer' ||
      typeof data.bankPending !== 'boolean'
    )
      return { state };
    return {
      state,
      bank: {
        bankPending: data.bankPending,
        bankReference: String(data.bankReference || pending.number),
        bankStatus: String(data.bankStatus || ''),
      },
    };
  } catch {
    return { state: 'unknown' };
  }
}

export async function verifyCheckout(
  ...args: Parameters<typeof verifyCheckoutDetails>
): Promise<Outcome> {
  return (await verifyCheckoutDetails(...args)).state;
}
