import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import { guestContext } from '../../services/checkoutRecovery';
import { receiptPixels } from '../../services/receiptPixels';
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
export default function BankTransfer({ order, accountId, accessToken, refresh }: Props) {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const info = record(order.bank);
  const receipts = Array.isArray(order.transfer_receipts)
    ? order.transfer_receipts.map(record)
    : [];
  const number = String(order.orderNumber || '');
  const currency = String(info.currency || '');
  const pending = receipts
    .filter((r) => r.status === 'pending')
    .reduce((n, r) => n + Number(r.minor), 0);
  const cents = (x: unknown) => Math.round(Number(x || 0) * 100);
  const outstanding = Math.max(
    0,
    cents(order.displayTotal) - cents(order.displayAmountPaid) - pending,
  );
  const due = cents(order.displayAmountDueNow);
  const deadline = Date.parse(String(info.deadline));
  const closed = ['cancelled', 'completed'].includes(String(order.orderStatus));
  const expired = due > 0 && deadline < Date.now();
  if (
    order.paymentMethod !== 'bank_transfer' ||
    !info.account ||
    !Number.isFinite(deadline) ||
    closed ||
    currency !== order.displayCurrency
  )
    return null;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file || sending.current) return;
    const value = String(new FormData(e.currentTarget).get('amount'));
    const minor = cents(value);
    if (!/^\d+(\.\d{1,2})?$/.test(value) || minor < 1 || minor > outstanding) {
      setMessage(tr('Check the amount transferred.', 'راجع قيمة الحوالة.'));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    sending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const pixels = await receiptPixels(file);
      const response = await fetch('/api/bank-receipt', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          number,
          minor,
          currency,
          pixels,
          accountId,
          guestContext: accountId ? undefined : guestContext(),
          accessToken,
        }),
      });
      if (response.status === 409) {
        setMessage(
          tr(
            'Check the deadline, remaining balance and whether this receipt was already used.',
            'راجع المهلة والرصيد المتبقي وتأكد أن الإيصال لم يُستخدم مسبقاً.',
          ),
        );
        return;
      }
      if (!response.ok || !(await response.json()).ok) throw new Error('submission_failed');
      setFile(null);
      setMessage(
        tr(
          'Received for review. Your balance changes only after approval.',
          'استلمنا الإيصال للمراجعة. يتغيّر الرصيد بعد الاعتماد فقط.',
        ),
      );
      await refresh();
    } catch {
      setMessage(
        controller.signal.aborted
          ? tr(
              'Upload stopped. Check the order before retrying.',
              'توقف الرفع. راجع الطلب قبل إعادة المحاولة.',
            )
          : tr(
              'Upload not confirmed. Check your photo and connection, then retry.',
              'لم يتأكد الرفع. راجع الصورة والاتصال وأعد المحاولة.',
            ),
      );
    } finally {
      setBusy(false);
      sending.current = false;
      active.current = null;
    }
  }
  return (
    <section className="sh-bank" aria-label={tr('Bank Transfer', 'حوالة مصرفية')}>
      <h2>{tr('Bank Transfer', 'حوالة مصرفية')}</h2>
      {outstanding > 0 && !expired && (
        <>
          <dl>
            {[
              [tr('Bank', 'المصرف'), info.bank],
              [tr('Beneficiary', 'المستفيد'), info.beneficiary],
              [tr('Account', 'الحساب'), info.account],
              [tr('Transfer reference', 'مرجع الحوالة'), number],
              [tr('Currency', 'العملة'), currency],
            ].map(([key, value]) => (
              <div key={String(key)}>
                <dt>{String(key)}</dt>
                <dd>
                  <bdi>{String(value)}</bdi>
                </dd>
              </div>
            ))}
            {due > 0 && (
              <div>
                <dt>{tr('Pay by', 'آخر موعد')}</dt>
                <dd>
                  {new Date(deadline).toLocaleString(lang === 'ar' ? 'ar-LY' : 'en-GB', {
                    timeZone: 'Africa/Tripoli',
                  })}{' '}
                  · {tr('Tripoli', 'طرابلس')}
                </dd>
              </div>
            )}
          </dl>
          <p>{String(info.reference)}</p>
          <p>{String(info.instructions)}</p>
        </>
      )}
      {expired && outstanding > 0 && (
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
              ? tr('Rejected · submit a replacement', 'مرفوض · أرسل إيصالاً بديلاً')
              : tr('Under review', 'قيد المراجعة')}
          {typeof r.note === 'string' && r.note ? ' · ' + r.note : ''}
        </p>
      ))}
      {outstanding > 0 && !expired && (
        <form onSubmit={(event) => void submit(event)}>
          <label>
            {tr('Amount transferred', 'قيمة الحوالة')} · {currency}
            <input
              name="amount"
              type="number"
              min="0.01"
              step="0.01"
              max={(outstanding / 100).toFixed(2)}
              inputMode="decimal"
              required
              defaultValue={(
                (Math.min(outstanding, Math.max(0, due - pending)) || outstanding) / 100
              ).toFixed(2)}
              disabled={busy}
            />
          </label>
          <label>
            {tr(
              'Receipt photo · JPEG, PNG, WebP or supported HEIC · up to 25 MB',
              'صورة الإيصال · JPEG أو PNG أو WebP أو HEIC المدعوم · حتى 25 ميغابايت',
            )}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
              required
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setMessage('');
              }}
            />
          </label>
          <button className="btn-primary" type="submit" disabled={busy || !file}>
            {busy
              ? tr('Uploading…', 'جارٍ الرفع…')
              : tr('Submit receipt for review', 'إرسال الإيصال للمراجعة')}
          </button>
          {busy && (
            <button type="button" className="btn-secondary" onClick={() => active.current?.abort()}>
              {tr('Cancel', 'إلغاء')}
            </button>
          )}
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
