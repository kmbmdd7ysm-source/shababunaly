type OrderRow = Record<string, unknown>;
type GuestHandoff = { number: string; order: OrderRow; expiresAt: number };
let pendingHandoff: GuestHandoff | null = null;

export const normalizeTrackingNumber = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const normalized = value.trim().toUpperCase();
  return /^(SHB|LHA)-\d{8}-\d{7}$/.test(normalized) ? normalized : '';
};

export const normalizeTrackingEmail = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const normalized = value.trim().toLowerCase();
  return normalized.length <= 254 &&
    !/\p{Cc}/u.test(normalized) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
    ? normalized
    : '';
};

export function rememberGuestHandoff(order: OrderRow): void {
  const number = normalizeTrackingNumber(order.orderNumber);
  pendingHandoff = number ? { number, order, expiresAt: Date.now() + 60_000 } : null;
}

export function readGuestHandoff(number: string): OrderRow | null {
  const entry = pendingHandoff;
  return entry?.number === normalizeTrackingNumber(number) && entry.expiresAt > Date.now()
    ? entry.order
    : null;
}

export function clearGuestHandoff(number: string): void {
  if (pendingHandoff?.number === normalizeTrackingNumber(number)) pendingHandoff = null;
}

export function readGuestAccessToken(number: string): string {
  try {
    return sessionStorage.getItem(`shababuna-order-access:${number}`) || '';
  } catch {
    return '';
  }
}

export function saveGuestAccessToken(number: string, token: string): void {
  try {
    const key = `shababuna-order-access:${number}`;
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    // Router state can carry the verified token even if browser storage is disabled.
  }
}

export const guestTrackingMessages = {
  invalid: {
    en: 'Check the order number and email format.',
    ar: 'تأكد من صيغة رقم الطلب والبريد الإلكتروني.',
  },
  'not-found': {
    en: 'No matching order was found. Check both details and try again.',
    ar: 'ما لقيناش طلب مطابق. راجع الرقم والبريد وحاول مرة ثانية.',
  },
  'rate-limited': {
    en: 'Too many attempts. Wait a few minutes before trying again.',
    ar: 'المحاولات كثيرة. استنى شوية قبل ما تحاول مرة ثانية.',
  },
  error: {
    en: 'Order tracking is temporarily unavailable. Try again later.',
    ar: 'تتبّع الطلبات مش متاح توا. حاول مرة ثانية بعد شوية.',
  },
} as const;
