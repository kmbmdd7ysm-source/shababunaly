import { guestContext } from './checkoutRecovery';

export type GiftStatus = {
  reference: string;
  amount: number;
  currency: string;
  state:
    | 'AWAITING_FUNDING'
    | 'UNDER_REVIEW'
    | 'ACTIVE'
    | 'CANCELLED'
    | 'PARTIAL'
    | 'REDEEMED'
    | 'SUSPENDED'
    | 'REFUNDED';
  method: 'cash' | 'bank_transfer';
  createdAt: string;
  bank?: {
    bank: string;
    beneficiary: string;
    account: string;
    instructions: string;
    reference: string;
    hours: number;
  };
};
export type GiftOptions = {
  issuing: boolean;
  redeeming: boolean;
  basisPoints: number;
  limit: { min: number; max: number; denominations: number[] };
  custom: boolean;
  bankAvailable: boolean;
};
export type GiftPreview = {
  debit: number;
  discount: number;
  due: number;
  cardCurrency: string;
  remaining: number;
  currency: string;
};
export const giftMoney = (minor: number, currency: string) =>
  (minor / 100).toFixed(2) + ' ' + currency;

export async function giftRequest<T>(
  data: Record<string, unknown>,
  ownerId?: string | null,
  signal?: AbortSignal,
): Promise<T> {
  const owned = ['request', 'status', 'submit'].includes(String(data.action));
  const body = owned
    ? { ...data, ...(ownerId ? { accountId: ownerId } : { guestContext: guestContext() }) }
    : data;
  const response = await fetch('/api/gift-card', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
    signal: signal ?? AbortSignal.timeout(20000),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('gift_unavailable');
  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== 'object' ||
    !('ok' in payload) ||
    payload.ok !== true ||
    !('result' in payload) ||
    typeof payload.result !== 'object' ||
    !payload.result
  )
    throw new Error('gift_unavailable');
  return payload.result as T;
}
