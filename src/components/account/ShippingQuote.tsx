import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import { guestContext } from '../../services/checkoutRecovery';
import './shipping-quote.css';

type Offer = {
  reference: string;
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';
  shipping?: number;
  total: number | null;
  minDays?: number;
  maxDays?: number;
  message?: string;
  validUntil?: string;
};
type Summary = {
  number: string;
  merchandise: number;
  currency: string;
  history: Offer[];
  bankAvailable: boolean;
  payable: boolean;
};
type Command = 'read' | 'accept' | 'decline' | 'bank_transfer';
type Props = {
  number: string;
  accountId: string | null;
  accessToken: string;
  refreshOrder: () => Promise<void>;
};

export default function ShippingQuote({ number, accountId, accessToken, refreshOrder }: Props) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const tr = (en: string, arabic: string) => (ar ? arabic : en);
  const [data, setData] = useState<Summary>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const active = useRef<AbortController | null>(null);
  const refresh = useRef(refreshOrder);
  useEffect(() => {
    refresh.current = refreshOrder;
  }, [refreshOrder]);

  const send = useCallback(
    async (action: Command, quote?: Offer, currency?: string) => {
      active.current?.abort();
      const pending = new AbortController();
      active.current = pending;
      setBusy(true);
      setFailed(false);
      try {
        const response = await fetch('/api/shipping-quote', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          signal: pending.signal,
          body: JSON.stringify({
            number,
            accountId,
            accessToken,
            action,
            guestContext: accountId || accessToken ? undefined : guestContext(),
            reference: quote?.reference,
            total: quote?.total,
            currency,
          }),
        });
        if (!response.ok) throw new Error('quote_unavailable');
        const next: Summary = await response.json();
        if (next.number !== number || !Array.isArray(next.history))
          throw new Error('invalid_quote');
        if (!pending.signal.aborted) {
          setData(next);
          if (next.payable || next.history[0]?.status === 'REJECTED') await refresh.current();
        }
      } catch {
        if (!pending.signal.aborted) setFailed(true);
      } finally {
        if (!pending.signal.aborted) setBusy(false);
      }
    },
    [accessToken, accountId, number],
  );
  useEffect(() => {
    void send('read');
    return () => active.current?.abort();
  }, [send]);
  const offer = data?.history[0];
  useEffect(() => {
    const check = () =>
      setExpired(Boolean(offer?.validUntil && Date.parse(offer.validUntil) <= Date.now()));
    check();
    if (!offer?.validUntil) return;
    const interval = setInterval(check, 1000);
    return () => clearInterval(interval);
  }, [offer]);
  const amount = (minor: number) => (
    <bdi>
      {(minor / 100).toFixed(2)} {data?.currency}
    </bdi>
  );
  const state =
    expired && ['ACCEPTED', 'SENT'].includes(offer?.status || '') ? 'EXPIRED' : offer?.status;
  const closed = state === 'REJECTED' || state === 'CANCELLED';
  const lines = offer?.total != null && offer.shipping != null;
  return (
    <section className="shipping-quote" aria-labelledby="shipping-quote-heading" aria-busy={busy}>
      <h3 id="shipping-quote-heading">{tr('International shipping quote', 'عرض الشحن الدولي')}</h3>
      {offer && <bdi dir="ltr">{offer.reference}</bdi>}
      {busy && <p role="status">{tr('Checking the quote…', 'جارٍ التحقق من العرض…')}</p>}
      {failed && (
        <p role="alert">
          {tr(
            'We could not verify this quote. Refresh to check the latest offer and availability before continuing.',
            'تعذّر التحقق من العرض. حدّث البيانات لمراجعة السعر والتوفر قبل المتابعة.',
          )}
        </p>
      )}
      {data && !failed && (
        <>
          {(!offer || state === 'DRAFT') && (
            <p>
              {tr(
                'We are checking delivery costs. No payment is due. Check back here for your quote.',
                'نراجع تكلفة التوصيل. لا يلزم الدفع الآن. سيظهر عرض الشحن هنا.',
              )}
            </p>
          )}
          {closed && (
            <p role="status">
              {tr('Quote declined. No payment was taken.', 'تم رفض العرض ولم يُخصم أي مبلغ.')}
            </p>
          )}
          {state === 'EXPIRED' && (
            <p role="status">
              {tr(
                'This quote has expired. Contact the store for an updated offer.',
                'انتهت صلاحية العرض. تواصل مع المتجر لتحديثه.',
              )}
            </p>
          )}
          <dl>
            <div>
              <dt>{tr('Items', 'المنتجات')}</dt>
              <dd>{amount(data.merchandise)}</dd>
            </div>
            {offer?.shipping != null && offer.total != null && (
              <>
                <div>
                  <dt>{tr('Shipping', 'الشحن')}</dt>
                  <dd>{amount(offer.shipping)}</dd>
                </div>
                <div>
                  <dt>{tr('Quoted total', 'إجمالي العرض')}</dt>
                  <dd>{amount(offer.total)}</dd>
                </div>
              </>
            )}
          </dl>
          {lines && offer && !closed && state !== 'EXPIRED' && (
            <>
              <p>
                {tr('Estimated delivery after dispatch', 'المدة المتوقعة بعد الإرسال')}{' '}
                <bdi>
                  {offer.minDays}–{offer.maxDays}
                </bdi>{' '}
                {tr('days', 'أيام')}
              </p>
              {offer.validUntil && (
                <p>
                  {tr('Valid until', 'صالح حتى')}{' '}
                  <time dateTime={offer.validUntil}>
                    {new Date(offer.validUntil).toLocaleString(ar ? 'ar-LY' : 'en')}
                  </time>
                </p>
              )}
              {offer.message && <p dir="auto">{offer.message}</p>}
              {state === 'SENT' && (
                <>
                  <p>
                    {tr(
                      'Accepting confirms the quoted amount. Stock is checked before payment.',
                      'القبول يؤكد قيمة العرض. نتحقق من المخزون قبل الدفع.',
                    )}
                  </p>
                  <button
                    disabled={busy}
                    type="button"
                    className="btn-primary"
                    onClick={() => void send('accept', offer, data.currency)}
                  >
                    {tr('Accept quote', 'قبول العرض')}
                  </button>
                  <button
                    disabled={busy}
                    type="button"
                    className="btn-secondary"
                    onClick={() => void send('decline', offer, data.currency)}
                  >
                    {tr('Decline quote', 'رفض العرض')}
                  </button>
                </>
              )}
              {state === 'ACCEPTED' && !data.payable && (
                <>
                  <p role="status">
                    {tr(
                      'Quote accepted. No payment collected.',
                      'تم قبول العرض. لم يُحصّل أي مبلغ.',
                    )}
                  </p>
                  {data.bankAvailable ? (
                    <button
                      disabled={busy}
                      type="button"
                      className="btn-primary"
                      onClick={() => void send('bank_transfer', offer, data.currency)}
                    >
                      {tr('Continue with bank transfer', 'المتابعة بحوالة مصرفية')}
                    </button>
                  ) : (
                    <p>
                      {tr(
                        'Payment is currently unavailable. Please contact the store before the quote expires.',
                        'الدفع غير متاح حالياً. تواصل مع المتجر قبل انتهاء العرض.',
                      )}
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {data.history.length > 1 && (
            <details>
              <summary>{tr('Previous versions', 'العروض السابقة')}</summary>
              {data.history.slice(1).map((past) => (
                <p key={past.reference}>
                  <bdi>{past.reference}</bdi> ·{' '}
                  {past.total == null ? tr('Request', 'طلب') : amount(past.total)}
                </p>
              ))}
            </details>
          )}
        </>
      )}
      {!closed && (
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => void send('read')}
        >
          {tr('Refresh quote', 'تحديث العرض')}
        </button>
      )}
    </section>
  );
}
