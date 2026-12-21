import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import {
  giftMoney,
  giftRequest,
  type GiftOptions,
  type GiftPreview,
} from '../../services/giftCards';
import '../../styles/gift-payment.css';

export interface GiftSelection {
  giftCode: string;
  giftExpectedDebit: number;
  giftExpectedDiscount: number;
}
type Props = {
  currency: string;
  merchandise: number;
  shipping: number;
  eligible: number;
  disabled: boolean;
  onChange: (next: GiftSelection | null) => void;
};
export default function GiftPayment({
  currency,
  merchandise,
  shipping,
  eligible,
  disabled,
  onChange,
}: Props) {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [applied, setApplied] = useState<GiftPreview | null>(null);
  const sequence = useRef({ id: 0 });
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    setAvailable(false);
    void giftRequest<GiftOptions>({ action: 'options', currency })
      .then((options) => {
        if (active) setAvailable(options.redeeming === true);
      })
      .catch(() => {
        if (active) setAvailable(false);
      });
    return () => {
      active = false;
    };
  }, [currency]);
  const notify = useRef(onChange);
  useEffect(() => {
    notify.current = onChange;
  }, [onChange]);
  useEffect(() => {
    const current = sequence.current;
    current.id++;
    setApplied(null);
    setError(false);
    setBusy(false);
    notify.current(null);
    return () => {
      current.id++;
    };
  }, [currency, merchandise, eligible, shipping]);
  async function apply() {
    if (busy || disabled) return;
    const id = ++sequence.current.id;
    setBusy(true);
    setError(false);
    try {
      const preview = await giftRequest<GiftPreview>({
        action: 'preview',
        currency,
        merchandise,
        eligible,
        shipping,
        code,
      });
      if (id !== sequence.current.id) return;
      if (
        preview.currency !== currency ||
        preview.debit <= 0 ||
        preview.discount < 0 ||
        ![preview.debit, preview.discount, preview.due, preview.remaining].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ) ||
        preview.debit + preview.discount + preview.due !== merchandise + shipping
      )
        throw new Error();
      setApplied(preview);
      onChange({
        giftCode: code.trim(),
        giftExpectedDebit: preview.debit,
        giftExpectedDiscount: preview.discount,
      });
      setCode('');
    } catch {
      if (id === sequence.current.id) setError(true);
    } finally {
      if (id === sequence.current.id) setBusy(false);
    }
  }
  if (!available) return null;
  return (
    <details className="gift-payment">
      <summary>{tr('Use a gift card', 'استخدم بطاقة هدية')}</summary>
      {applied ? (
        <div role="status">
          <p>
            {tr('Discount on eligible items', 'خصم المنتجات المؤهلة')}{' '}
            <bdi>{giftMoney(applied.discount, currency)}</bdi>
          </p>
          <p>
            {tr('Gift payment', 'المدفوع بالبطاقة')} <bdi>{giftMoney(applied.debit, currency)}</bdi>
          </p>
          <p>
            {tr('To pay after gift card', 'المتبقي للدفع')}{' '}
            <bdi>{giftMoney(applied.due, currency)}</bdi>
          </p>
          <p>
            {tr('Card balance after confirmation', 'رصيد البطاقة بعد التأكيد')}{' '}
            <bdi>{giftMoney(applied.remaining, applied.cardCurrency)}</bdi>
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setApplied(null);
              onChange(null);
            }}
          >
            {tr('Remove card', 'إزالة البطاقة')}
          </button>
        </div>
      ) : (
        <>
          <label>
            {tr('Gift card code', 'رمز بطاقة الهدية')}
            <input
              type="password"
              autoComplete="off"
              dir="ltr"
              maxLength={80}
              spellCheck={false}
              value={code}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (code.trim()) void apply();
                }
              }}
              onChange={(event) => setCode(event.target.value)}
              disabled={disabled || busy}
            />
          </label>
          <button
            type="button"
            disabled={disabled || busy || !code.trim()}
            onClick={() => void apply()}
          >
            {busy ? tr('Checking…', 'جارٍ التحقق…') : tr('Check and apply', 'تحقق وطبّق')}
          </button>
          {error && (
            <p role="alert">
              {tr(
                'Check the code and balance, then try again.',
                'تحقق من الرمز والرصيد وحاول مجدداً.',
              )}
            </p>
          )}
        </>
      )}
    </details>
  );
}
