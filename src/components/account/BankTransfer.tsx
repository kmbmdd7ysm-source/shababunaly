import { useLanguage } from '../../context/LanguageContext';
import { guestContext } from '../../services/checkoutRecovery';
import { postWithProgress } from '../../services/privateUploads';
import ReceiptUpload, { useExpired } from './ReceiptUpload';
import TransferValue, { isLibyanIban } from './TransferValue';
import './bank-transfer.css';

type Props = {
  order: Record<string, unknown>;
  accountId: string | null;
  accessToken: string;
  refresh: () => Promise<void>;
};
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}
function receiptGuest(accountId: string | null, accessToken: string) {
  if (accountId) return undefined;
  try {
    return guestContext();
  } catch (error) {
    // A verified guest link also works on devices with blocked Web Storage.
    if (accessToken) return undefined;
    throw error;
  }
}

export default function BankTransfer({ order, accountId, accessToken, refresh }: Props) {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const info = record(order.bank);
  const receipts = Array.isArray(order.transfer_receipts)
    ? order.transfer_receipts.map(record)
    : [];
  const number = String(order.orderNumber || '');
  const awaiting = order.bankPending === true || order.bankStatus === 'AWAITING_BANK_INSTRUCTIONS';
  const bankExpired = order.bankStatus === 'PAYMENT_EXPIRED';
  const reference = String(order.bankReference || number);
  const currency = String(order.displayCurrency);
  const pending = receipts
    .filter((r) => r.status === 'pending')
    .reduce((n, r) => n + Number(r.minor), 0);
  const cents = (x: unknown) => Math.round(Number(x || 0) * 100);
  // Keep already submitted proofs out of the available upload amount, while
  // OrderDetailPage continues to show the verified (uncredited) balance.
  const balance =
    order.displayOutstandingBalance == null
      ? cents(order.displayTotal) - cents(order.displayAmountPaid)
      : cents(order.displayOutstandingBalance);
  const outstanding = Math.max(0, balance - pending);
  const due = cents(order.displayAmountDueNow);
  const suggested = Math.min(outstanding, Math.max(0, due - pending)) || outstanding;
  const iban = isLibyanIban(String(info.account));
  const deadline = Date.parse(String(awaiting ? order.bankDeadline : info.deadline));
  const elapsed = useExpired(deadline);
  const closed = ['cancelled', 'completed'].includes(String(order.orderStatus));
  const settled =
    ['paid', 'refunded', 'partially_refunded'].includes(String(order.paymentStatus)) ||
    ['FULLY_PAID', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(String(order.bankStatus));
  const historyOnly = settled && receipts.length > 0;
  const cancelled = order.paymentStatus === 'cancelled' || order.bankStatus === 'CANCELLED';
  const expired = bankExpired || (!settled && (awaiting || due > 0) && elapsed);
  if (
    order.paymentMethod !== 'bank_transfer' ||
    !number ||
    order.shippingQuoteRequired ||
    (closed && !bankExpired && !historyOnly) ||
    (!awaiting &&
      !bankExpired &&
      !historyOnly &&
      ((info.beneficiary != null && typeof info.beneficiary !== 'string') ||
        ![info.account, info.bank, info.instructions, info.reference].every(
          (field) => typeof field === 'string' && field.trim(),
        ) ||
        !Number.isFinite(deadline) ||
        !['USD', 'LYD'].includes(currency) ||
        info.currency !== order.displayCurrency))
  )
    return null;
  const title = tr('Bank Transfer', 'حوالة مصرفية');
  const date = (time: number) =>
    new Date(time).toLocaleString(lang === 'ar' ? 'ar-LY' : 'en-GB', {
      timeZone: 'Africa/Tripoli',
    });
  const canPay =
    !awaiting &&
    !settled &&
    !cancelled &&
    !expired &&
    outstanding > 0 &&
    order.centerVisionSynced !== false;
  return (
    <section className="sh-bank" aria-label={title}>
      <h2>{title}</h2>
      {awaiting && !settled && !cancelled && !expired && (
        <>
          <p role="status">
            {tr(
              'Your order has been received. Bank transfer instructions will be provided separately.',
              'تم استلام طلبك. سيتم تزويدك ببيانات التحويل المصرفي.',
            )}
          </p>
          <p>
            {tr('Transfer reference', 'مرجع الحوالة')} · <bdi dir="ltr">{reference}</bdi>
          </p>
          {Number.isFinite(deadline) && (
            <p>
              {tr('Reservation expires', 'انتهاء الحجز')} · {date(deadline)} ·{' '}
              {tr('Tripoli', 'طرابلس')}
            </p>
          )}
        </>
      )}
      {canPay && (
        <>
          <dl>
            {[
              [tr('Bank', 'المصرف'), info.bank],
              [tr('Transfer amount', 'مبلغ الحوالة'), (suggested / 100).toFixed(2), true],
              [iban ? 'IBAN' : tr('Account', 'الحساب'), info.account, true],
              ...(!iban && typeof info.identifier === 'string' && info.identifier
                ? [[tr('Account identifier', 'معرّف الحساب'), info.identifier]]
                : []),
              [tr('Transfer reference', 'مرجع الحوالة'), reference, true],
              [tr('Currency', 'العملة'), currency],
            ].map(([key, value, copy]) => (
              <div key={String(key)}>
                <dt>{String(key)}</dt>
                <dd>
                  {copy ? (
                    <TransferValue key={String(value)} label={String(key)} value={String(value)} />
                  ) : (
                    <bdi>{String(value)}</bdi>
                  )}
                </dd>
              </div>
            ))}
            {due > 0 && (
              <div>
                <dt>{tr('Pay by', 'آخر موعد')}</dt>
                <dd>
                  {date(deadline)} · {tr('Tripoli', 'طرابلس')}
                </dd>
              </div>
            )}
          </dl>
          <p>{String(info.reference)}</p>
          <p>{String(info.instructions)}</p>
        </>
      )}
      {expired && (bankExpired || outstanding > 0) && (
        <p>
          {tr(
            'The transfer deadline has passed. Contact the store before paying.',
            'انتهت مهلة الحوالة. تواصل مع المتجر قبل الدفع.',
          )}
        </p>
      )}
      {receipts.map((r, index) => (
        <p key={String(r.createdAt) + index}>
          <bdi>
            {(Number(r.minor) / 100).toFixed(2)} {currency}
          </bdi>{' '}
          ·{' '}
          {r.status === 'approved'
            ? tr('Approved', 'معتمد')
            : r.status === 'rejected'
              ? canPay
                ? tr('Rejected · submit a replacement', 'مرفوض · أرسل إيصالاً بديلاً')
                : tr('Rejected', 'مرفوض')
              : tr('Under review', 'قيد المراجعة')}
          {typeof r.note === 'string' && r.note ? ' · ' + r.note : ''}
          {typeof r.reviewedAt === 'string' && Number.isFinite(Date.parse(r.reviewedAt)) && (
            <>
              {' '}
              ·{' '}
              <time dateTime={r.reviewedAt}>
                {date(Date.parse(r.reviewedAt))} · {tr('Tripoli', 'طرابلس')}
              </time>
            </>
          )}
        </p>
      ))}
      {canPay && (
        <ReceiptUpload
          key={JSON.stringify([number, accountId, reference, currency])}
          amount={{
            currency,
            outstanding,
            suggested,
          }}
          onSuccess={refresh}
          onUpload={async (pixels, control, minor) => {
            const response = await postWithProgress(
              '/api/bank-receipt',
              { 'Content-Type': 'application/json' },
              JSON.stringify({
                number,
                minor,
                currency,
                pixels,
                accountId,
                guestContext: receiptGuest(accountId, accessToken),
                accessToken,
              }),
              control,
            );
            if (response.status === 409) throw new Error('receipt_conflict');
            if (!response.ok || (await response.json()).ok !== true)
              throw new Error('submission_failed');
          }}
        />
      )}
    </section>
  );
}
