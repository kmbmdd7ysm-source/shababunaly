import { useState, type FormEvent } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { giftMoney, giftRequest, type GiftStatus } from '../services/giftCards';
import { receiptPixels } from '../services/receiptPixels';
import { Link } from 'react-router-dom';

export function GiftBalance() {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [code, setCode] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  async function check(e: FormEvent) {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setResult('');
    try {
      const data = await giftRequest<{ suffix: string; balance: number; currency: string }>({
        action: 'balance',
        code,
      });
      setResult('•••• ' + data.suffix + ' · ' + giftMoney(data.balance, data.currency));
      setCode('');
    } catch {
      setResult(tr('Check the code and try again.', 'تحقق من الرمز وحاول مجدداً.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="gc-balance">
      <summary>{tr('Check a gift card balance', 'تحقق من رصيد البطاقة')}</summary>
      <form onSubmit={(e) => void check(e)}>
        <label>
          {tr('Gift card code', 'رمز البطاقة')}
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            value={code}
            maxLength={80}
            onChange={(e) => {
              setCode(e.target.value);
              setResult('');
            }}
            disabled={busy}
          />
        </label>
        <button className="gc-submit" type="submit" disabled={busy || !code.trim()}>
          {tr('Check balance', 'تحقق من الرصيد')}
        </button>
        {result && (
          <p role="status">
            <bdi>{result}</bdi>
          </p>
        )}
      </form>
    </details>
  );
}

export function GiftFunding({
  card,
  owner,
  setCard,
  done,
}: {
  card: GiftStatus;
  owner: string | null;
  setCard: (card: GiftStatus) => void;
  done: () => void;
}) {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const bank = card.bank;
  const expired = !!bank && Date.parse(card.createdAt) + bank.hours * 3600000 < Date.now();
  const state = {
    AWAITING_FUNDING: tr('Awaiting payment', 'بانتظار الدفع'),
    UNDER_REVIEW: tr(
      'Receipt under review. Your balance is still pending.',
      'الإيصال قيد المراجعة. الرصيد لم يُفعّل بعد.',
    ),
    ACTIVE: tr(
      'Funded. The team can now deliver the card code securely.',
      'تم تأكيد التمويل. يمكن للفريق الآن تسليم الرمز بأمان.',
    ),
    CANCELLED: tr('Request cancelled', 'أُلغي الطلب'),
    PARTIAL: tr('Partially redeemed', 'استُخدم جزء من الرصيد'),
    REDEEMED: tr('Redeemed', 'استُخدم كامل الرصيد'),
    SUSPENDED: tr(
      'Suspended. Contact us with your reference.',
      'البطاقة معلّقة. تواصل معنا برقم المرجع.',
    ),
    REFUNDED: tr('Funding refunded', 'تم ردّ قيمة البطاقة'),
  }[card.state];
  async function update(upload = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const data =
        upload && file
          ? { action: 'submit', pixels: await receiptPixels(file) }
          : { action: 'status' };
      const latest = await giftRequest<GiftStatus>({ ...data, reference: card.reference }, owner);
      if (latest.reference !== card.reference) throw new Error();
      setCard(latest);
      setFile(null);
    } catch {
      setError(
        upload
          ? tr(
              'Check the image and connection. You can retry without a new request.',
              'تحقق من الصورة والاتصال. يمكنك إعادة المحاولة بنفس الطلب.',
            )
          : tr('Could not refresh this request. Try again.', 'تعذر تحديث الطلب. حاول مجدداً.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="gc-form gc-success">
      <h2>{tr('Gift card request', 'طلب بطاقة هدية')}</h2>
      <bdi>
        {card.reference} · {giftMoney(card.amount, card.currency)}
      </bdi>
      <p role="status">{state}</p>
      {card.state === 'AWAITING_FUNDING' &&
        (bank ? (
          expired ? (
            <p>
              {tr(
                'The transfer window has closed. Contact us before paying.',
                'انتهت مهلة التحويل. تواصل معنا قبل الدفع.',
              )}
            </p>
          ) : (
            <>
              <p>
                {bank.bank} · {bank.beneficiary}
              </p>
              <bdi>{bank.account}</bdi>
              <p>{bank.instructions}</p>
              <p>
                {bank.reference} · <bdi>{card.reference}</bdi>
              </p>
              <p>
                {tr('Transfer before', 'آخر موعد للتحويل')}{' '}
                {new Date(Date.parse(card.createdAt) + bank.hours * 3600000).toLocaleString(lang)}
              </p>
              <label>
                {tr(
                  'Transfer receipt · JPEG, PNG or WebP, up to 25 MB',
                  'إيصال التحويل · JPEG أو PNG أو WebP حتى 25 ميغابايت',
                )}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  disabled={busy}
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
              <button
                className="gc-submit"
                type="button"
                disabled={!file || busy}
                onClick={() => void update(true)}
              >
                {tr('Submit receipt for review', 'أرسل الإيصال للمراجعة')}
              </button>
            </>
          )
        ) : (
          <p>
            {tr(
              'Keep this reference. Arrange cash collection with our team. The card is activated after staff verify payment.',
              'احتفظ بهذا المرجع ونسّق دفع القيمة نقداً مع فريقنا. تُفعّل البطاقة بعد تأكيد الاستلام.',
            )}
          </p>
        ))}
      <Link to="/contact">{tr('Contact Shababuna', 'تواصل مع شبابنا')}</Link>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="gc-submit" disabled={busy} onClick={() => void update()}>
        {busy ? tr('Checking…', 'جارٍ التحقق…') : tr('Refresh status', 'تحديث الحالة')}
      </button>
      <button type="button" className="gc-retry" disabled={busy} onClick={done}>
        {tr('New gift card', 'بطاقة جديدة')}
      </button>
    </section>
  );
}
