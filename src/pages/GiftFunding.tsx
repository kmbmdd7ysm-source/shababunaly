import { useRef, useState, type FormEvent } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { giftMoney, giftRequest, type GiftStatus } from '../services/giftCards';
import ReceiptUpload, { useExpired } from '../components/account/ReceiptUpload';
import TransferValue, { isLibyanIban } from '../components/account/TransferValue';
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
  const refreshing = useRef(false);
  const transfer = card.method === 'bank_transfer' && card.state === 'AWAITING_FUNDING';
  const bank =
    transfer &&
    card.fundingState !== 'AWAITING_BANK_INSTRUCTIONS' &&
    card.bank &&
    card.bank.currency === card.currency &&
    [card.bank.bank, card.bank.account, card.bank.instructions, card.bank.reference].every(
      (field) => typeof field === 'string' && field.trim(),
    )
      ? card.bank
      : undefined;
  const deadline = card.expiresAt
    ? Date.parse(card.expiresAt)
    : bank
      ? Date.parse(card.createdAt) + bank.hours * 3600000
      : Number.NaN;
  const elapsed = useExpired(deadline);
  const expired =
    transfer &&
    (card.fundingState === 'PAYMENT_EXPIRED' || elapsed || (!!bank && !Number.isFinite(deadline)));
  const expires =
    Number.isFinite(deadline) &&
    new Date(deadline).toLocaleString(lang === 'ar' ? 'ar-LY' : 'en-GB', {
      timeZone: 'Africa/Tripoli',
    });
  const state = {
    AWAITING_FUNDING: expired
      ? tr('Payment window closed', 'انتهت مهلة الدفع')
      : transfer && !bank
        ? tr('Awaiting bank instructions', 'بانتظار بيانات التحويل المصرفي')
        : tr('Awaiting payment', 'بانتظار الدفع'),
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
  function accept(latest: GiftStatus) {
    if (
      latest.reference !== card.reference ||
      latest.amount !== card.amount ||
      latest.currency !== card.currency ||
      latest.method !== card.method
    )
      throw new Error();
    setCard(latest);
  }
  async function update() {
    if (refreshing.current) return;
    refreshing.current = true;
    setBusy(true);
    setError('');
    try {
      accept(await giftRequest<GiftStatus>({ action: 'status', reference: card.reference }, owner));
    } catch {
      setError(tr('Could not refresh this request. Try again.', 'تعذر تحديث الطلب. حاول مجدداً.'));
    } finally {
      refreshing.current = false;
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
      {card.rejection && (
        <p role="alert">
          {tr('Receipt rejected', 'رُفض الإيصال')} · <bdi>{card.rejection}</bdi>
        </p>
      )}
      {card.state === 'AWAITING_FUNDING' &&
        (transfer ? (
          expired ? (
            <p>
              {tr(
                'The transfer window has closed. Contact us before paying.',
                'انتهت مهلة التحويل. تواصل معنا قبل الدفع.',
              )}
            </p>
          ) : !bank ? (
            <>
              <p>
                {tr(
                  'Your request has been received. Wait for verified bank instructions before paying. Refresh this request to check for updates.',
                  'تم استلام طلبك. انتظر بيانات التحويل المصرفي المعتمدة قبل الدفع. حدّث حالة الطلب للاطلاع على المستجدات.',
                )}
              </p>
              {expires && (
                <p>
                  {tr('Request expires', 'تنتهي المهلة')} {expires} · {tr('Tripoli', 'طرابلس')}
                </p>
              )}
            </>
          ) : (
            <>
              <p>{bank.bank}</p>
              <p>
                <TransferValue
                  key={bank.account}
                  value={bank.account}
                  label={isLibyanIban(bank.account) ? 'IBAN' : tr('Account', 'الحساب')}
                />
              </p>
              {!isLibyanIban(bank.account) && bank.identifier && (
                <p>
                  <bdi>{bank.identifier}</bdi>
                </p>
              )}
              <p>{bank.instructions}</p>
              <p>
                {bank.reference} ·{' '}
                <TransferValue
                  key={card.reference}
                  value={card.reference}
                  label={tr('Transfer reference', 'مرجع الحوالة')}
                />
              </p>
              <p>
                {tr('Transfer before', 'آخر موعد للتحويل')} {expires} · {tr('Tripoli', 'طرابلس')}
              </p>
              <ReceiptUpload
                key={card.reference}
                disabled={busy}
                buttonClassName="gc-submit"
                onBusyChange={setBusy}
                onUpload={async (pixels, control) => {
                  setError('');
                  const latest = await giftRequest<GiftStatus>(
                    { action: 'submit', reference: card.reference, pixels },
                    owner,
                    control,
                  );
                  control.signal.throwIfAborted();
                  if (latest.state !== 'UNDER_REVIEW') throw new Error();
                  accept(latest);
                }}
              />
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
