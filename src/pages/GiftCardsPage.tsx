import type { FormEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import Seo from '../components/common/Seo';
import TurnstileWidget from '../components/security/TurnstileWidget';
import Icon from '../components/icons/Icon';
import { useCommerce } from '../context/CommerceContext';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { giftRequest, type GiftOptions, type GiftStatus } from '../services/giftCards';
import { GiftBalance, GiftFunding } from './GiftFunding';
import '../styles/gift-cards.css';
import '../styles/domain-forms.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function GiftCardsPage(): ReactElement {
  const { user } = useAuth();
  const { currency } = useCommerce();
  return (
    <GiftBuilder
      key={JSON.stringify([user?.id, currency])}
      owner={user?.id ?? null}
      email={user?.email ?? ''}
      currency={currency}
    />
  );
}
function GiftBuilder({
  owner,
  email,
  currency,
}: {
  owner: string | null;
  email: string;
  currency: string;
}) {
  const { pick, lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [options, setOptions] = useState<GiftOptions | null>(null);
  const [amount, setAmount] = useState('');
  const [reload, setReload] = useState(0);
  const [self, setSelf] = useState(false);
  const [form, setForm] = useState({
    recipientName: '',
    recipientEmail: '',
    senderName: '',
    senderEmail: email,
    message: '',
    deliveryDate: '',
  });
  const [token, setToken] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'idle' | 'sending' | 'error'>('idle');
  const [method, setMethod] = useState('cash');
  const [domestic, setDomestic] = useState(false);
  const [failed, setFailed] = useState(false);
  const [card, setCard] = useState<GiftStatus | null>(null);
  const storage = 'shababuna:gift:reference:' + (owner || 'guest');
  const last = useRef<{ details: string; operation: string } | null>(null);
  const sending = useRef(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    void giftRequest<GiftOptions>({ action: 'options', currency })
      .then((result) => {
        if (!current) return;
        const values = result.limit?.denominations;
        if (
          !Array.isArray(values) ||
          !values.length ||
          !values.every((value) => Number.isSafeInteger(value) && value > 0)
        )
          throw new Error();
        setOptions(result);
        setAmount(String((values[1] ?? Number(values[0])) / 100));
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    try {
      const reference = sessionStorage.getItem(storage);
      if (reference)
        void giftRequest<GiftStatus>({ action: 'status', reference }, owner)
          .then((value) => {
            if (value.reference !== reference) throw new Error();
            if (current) setCard(value);
          })
          .catch(() => {
            if (current) setFailed(true);
          });
    } catch {
      /* Storage is optional for active requests. */
    }
    return () => {
      current = false;
    };
  }, [currency, owner, reload, storage]);
  const presets = options?.limit.denominations.map((n) => n / 100) ?? [];
  const minor = Math.round(Number(amount) * 100);
  const validAmount = Boolean(
    options?.issuing &&
    /^\d+(?:\.\d{1,2})?$/.test(amount) &&
    minor >= options.limit.min &&
    minor <= options.limit.max &&
    (options.custom || options.limit.denominations.includes(minor)),
  );
  const valid =
    Boolean(token) &&
    validAmount &&
    (method === 'cash' || (domestic && options?.bankAvailable)) &&
    (self || (form.recipientName.trim().length >= 2 && EMAIL_RE.test(form.recipientEmail))) &&
    form.senderName.trim().length >= 2 &&
    EMAIL_RE.test(form.senderEmail);
  const update = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || sending.current) return;
    sending.current = true;
    setStatus('sending');
    try {
      const details = {
        ...form,
        ...(self ? { recipientName: form.senderName, recipientEmail: form.senderEmail } : {}),
        amount: minor,
        currency,
        method,
        ...(method === 'bank_transfer' ? { country: 'LY' } : {}),
      };
      const signature = JSON.stringify(details);
      if (last.current?.details !== signature)
        last.current = { details: signature, operation: crypto.randomUUID() };
      const result = await giftRequest<GiftStatus>(
        {
          action: 'request',
          formType: 'gift_card_request',
          turnstileToken: token,
          details: { ...details, operation: last.current.operation },
        },
        owner,
      );
      if (
        !/^GC-[A-F0-9]{16}$/.test(result.reference) ||
        result.amount !== minor ||
        result.method !== method ||
        result.currency !== currency
      )
        throw new Error();
      setCard(result);
      try {
        sessionStorage.setItem(storage, result.reference);
      } catch {
        /* The reference remains visible. */
      }
      setStatus('idle');
    } catch {
      setStatus('error');
      setToken('');
      setAttempt((n) => n + 1);
    } finally {
      sending.current = false;
    }
  };
  const reset = () => {
    try {
      sessionStorage.removeItem(storage);
    } catch {
      /* Optional on this device. */
    }
    last.current = null;
    setToken('');
    setCard(null);
    setMethod('cash');
    setDomestic(false);
    setFailed(false);
    setForm({
      recipientName: '',
      recipientEmail: '',
      senderName: '',
      senderEmail: email,
      message: '',
      deliveryDate: '',
    });
  };
  return (
    <>
      <Seo
        title={pick({ en: 'Gift Cards', ar: 'بطاقات الهدايا' })}
        description={pick({
          en: 'Request a digital Shababuna gift card for a basketball player, teammate or friend.',
          ar: 'اطلب بطاقة هدية رقمية من شبابنا للاعب أو زميل أو صديق.',
        })}
        path="/gift-cards"
      />
      <div className="gc-page">
        <header className="gc-hero">
          <div className="gc-hero__art" aria-hidden="true">
            <span>{lang === 'ar' ? 'شبابنا' : 'SHABABUNA'}</span>
            <b>{pick({ en: 'GIFT CARD', ar: 'بطاقة هدية' })}</b>
          </div>
          <div className="gc-hero__copy">
            <h1>{pick({ en: 'Gift cards', ar: 'بطاقات الهدايا' })}</h1>
            <span>
              {pick({
                en: 'Choose an amount for yourself or someone else. Only verified payments activate cards.',
                ar: 'اختر القيمة لك أو لشخص آخر. تُفعّل البطاقة بعد تأكيد الدفع.',
              })}
            </span>
          </div>
        </header>

        <div className="gc-tools">
          <GiftBalance />
          {failed && (
            <p role="alert">
              {tr('Could not refresh gift card details.', 'تعذر تحديث بيانات بطاقات الهدايا.')}{' '}
              <button className="gc-retry" type="button" onClick={() => setReload((n) => n + 1)}>
                {tr('Retry', 'إعادة المحاولة')}
              </button>
            </p>
          )}
        </div>
        {card ? (
          <div className="gc-issued">
            <GiftFunding card={card} owner={owner} setCard={setCard} done={reset} />
          </div>
        ) : options?.issuing ? (
          <>
            {' '}
            <section className="gc-builder" aria-labelledby="gc-builder-title">
              <div className="gc-builder__intro">
                <p>01 / {pick({ en: 'Value', ar: 'القيمة' })}</p>
                <h2 id="gc-builder-title">
                  {pick({ en: 'Choose an amount.', ar: 'اختر قيمة الهدية.' })}
                </h2>
                <div
                  className="gc-presets"
                  role="group"
                  aria-label={pick({ en: 'Gift card value', ar: 'قيمة بطاقة الهدية' })}
                >
                  {presets.map((preset) => (
                    <button
                      key={preset}
                      aria-pressed={Number(amount) === preset}
                      type="button"
                      className={Number(amount) === preset ? 'is-active' : ''}
                      onClick={() => setAmount(String(preset))}
                    >
                      {preset} {currency}
                    </button>
                  ))}
                </div>
                {options.custom && (
                  <label className="gc-custom-amount">
                    <span>{pick({ en: 'Custom amount', ar: 'قيمة مخصصة' })}</span>
                    <div>
                      <input
                        inputMode="decimal"
                        value={amount}
                        onChange={(event) =>
                          setAmount(event.target.value.replace(/[^0-9.]/g, '').slice(0, 10))
                        }
                      />
                      <b>{currency}</b>
                    </div>
                    {!validAmount ? (
                      <small>
                        {pick({
                          en: 'Enter a valid gift-card value.',
                          ar: 'أدخل قيمة صالحة لبطاقة الهدية.',
                        })}
                      </small>
                    ) : null}
                  </label>
                )}

                <div className="gc-trust">
                  <span>01</span>
                  <p>
                    {tr(
                      'Pay in cash or use a listed transfer option.',
                      'ادفع نقداً أو اختر التحويل المصرفي عند توفره.',
                    )}
                  </p>
                  <span>02</span>
                  <p>
                    {tr(
                      'Our team verifies payment and delivers the code privately.',
                      'نتحقق من الدفع ونسلّم الرمز بشكل خاص.',
                    )}
                  </p>
                  {options.basisPoints > 0 && options.redeeming && (
                    <>
                      <span>03</span>
                      <p>
                        <bdi>{options.basisPoints / 100}%</bdi>{' '}
                        {tr(
                          'off eligible retail items paid by gift card. Delivery fees are excluded.',
                          'خصم على الجزء المدفوع بالبطاقة من منتجات التجزئة المؤهلة. لا يشمل التوصيل.',
                        )}
                      </p>
                    </>
                  )}
                </div>
              </div>
              <form className="gc-form" onSubmit={(event) => void submit(event)}>
                <fieldset disabled={status === 'sending'}>
                  {' '}
                  <div className="gc-form__head">
                    <p>02 / {pick({ en: 'Recipient', ar: 'المستلم' })}</p>
                    <h2>{pick({ en: 'Make it personal.', ar: 'خلّيها شخصية.' })}</h2>
                  </div>
                  <label className="gc-self">
                    <input
                      type="checkbox"
                      checked={self}
                      onChange={(e) => setSelf(e.target.checked)}
                    />
                    {tr('For myself', 'البطاقة لي')}
                  </label>
                  {!self && (
                    <div className="field-row">
                      <label className="field gc-field" data-field="recipient-name">
                        <span className="field__label">
                          {pick({ en: 'Recipient name', ar: 'اسم المستلم' })}
                        </span>
                        <div className="field__control gc-field-control">
                          <Icon name="user" size={20} />
                          <input
                            required
                            maxLength={120}
                            value={form.recipientName}
                            onChange={(e) => update('recipientName', e.target.value)}
                            autoComplete="name"
                          />
                        </div>
                      </label>
                      <label className="field gc-field" data-field="recipient-email">
                        <span className="field__label">
                          {pick({ en: 'Recipient email', ar: 'بريد المستلم' })}
                        </span>
                        <div className="field__control field__control--latin gc-field-control">
                          <Icon name="mail" size={20} />
                          <input
                            required
                            type="email"
                            value={form.recipientEmail}
                            onChange={(e) => update('recipientEmail', e.target.value)}
                            autoComplete="email"
                          />
                        </div>
                      </label>
                    </div>
                  )}
                  <div className="field-row">
                    <label className="field gc-field" data-field="sender-name">
                      <span className="field__label">{pick({ en: 'Your name', ar: 'اسمك' })}</span>
                      <div className="field__control gc-field-control">
                        <Icon name="user" size={20} />
                        <input
                          required
                          maxLength={120}
                          value={form.senderName}
                          onChange={(e) => update('senderName', e.target.value)}
                          autoComplete="name"
                        />
                      </div>
                    </label>
                    <label className="field gc-field" data-field="sender-email">
                      <span className="field__label">
                        {pick({ en: 'Your email', ar: 'بريدك' })}
                      </span>
                      <div className="field__control field__control--latin gc-field-control">
                        <Icon name="mail" size={20} />
                        <input
                          required
                          type="email"
                          value={form.senderEmail}
                          readOnly={Boolean(email)}
                          onChange={(e) => update('senderEmail', e.target.value)}
                          autoComplete="email"
                        />
                      </div>
                    </label>
                  </div>
                  <label className="field gc-field" data-field="delivery-date">
                    <span className="field__label">
                      {pick({
                        en: 'Preferred delivery date (optional)',
                        ar: 'تاريخ الإرسال المفضّل (اختياري)',
                      })}
                    </span>
                    <div className="field__control field__control--latin gc-field-control gc-field-control--date">
                      <Icon name="calendar" size={20} />
                      <input
                        type="date"
                        min={new Date().toISOString().slice(0, 10)}
                        value={form.deliveryDate}
                        onChange={(e) => update('deliveryDate', e.target.value)}
                      />
                    </div>
                  </label>
                  <label className="field gc-field" data-field="gift-message">
                    <span className="field__label">
                      {pick({ en: 'Gift message (optional)', ar: 'رسالة الهدية (اختياري)' })}
                    </span>
                    <div className="field__control field__control--textarea gc-field-control gc-field-control--textarea">
                      <Icon name="message" size={20} />
                      <textarea
                        rows={3}
                        maxLength={320}
                        value={form.message}
                        onChange={(e) => update('message', e.target.value)}
                      />
                    </div>
                  </label>
                  {options.bankAvailable && (
                    <label className="gc-self">
                      <input
                        type="checkbox"
                        checked={domestic}
                        onChange={(e) => {
                          setDomestic(e.target.checked);
                          if (!e.target.checked) setMethod('cash');
                        }}
                      />
                      {tr(
                        'Gift delivery is in Libya (enables Bank Transfer)',
                        'تسليم الهدية داخل ليبيا (يتيح الدفع بحوالة مصرفية)',
                      )}
                    </label>
                  )}
                  <label className="gc-method">
                    {tr('Funding method', 'طريقة التمويل')}
                    <select value={method} onChange={(e) => setMethod(e.target.value)}>
                      <option value="cash">{tr('Cash', 'نقداً')}</option>
                      {options.bankAvailable && domestic && (
                        <option value="bank_transfer">{tr('Bank Transfer', 'حوالة مصرفية')}</option>
                      )}
                    </select>
                  </label>
                  <TurnstileWidget
                    onToken={setToken}
                    key={attempt}
                    language={lang}
                    optionalWhenUnconfigured
                  />
                  {status === 'error' ? (
                    <p className="form-error" role="alert">
                      {pick({
                        en: 'The request could not be sent. Check the details and try again.',
                        ar: 'تعذر إرسال الطلب. راجع البيانات وحاول مرة أخرى.',
                      })}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    className="gc-submit"
                    disabled={!valid || status === 'sending'}
                  >
                    {status === 'sending'
                      ? pick({ en: 'Sending…', ar: 'جارٍ الإرسال…' })
                      : pick({ en: 'Request funding', ar: 'أرسل طلب التمويل' })}
                  </button>
                  <p className="gc-form__note">
                    {tr(
                      'Submitting this request does not charge you. Keep your reference for payment.',
                      'لا تُخصم أي قيمة بمجرد الطلب. احتفظ بالمرجع للدفع.',
                    )}
                  </p>
                </fieldset>
              </form>
            </section>
          </>
        ) : (
          !failed && (
            <p className="gc-tools" role="status">
              {options
                ? tr('New cards are temporarily unavailable.', 'إصدار بطاقات جديدة متوقف مؤقتاً.')
                : tr('Loading options…', 'جارٍ تحميل الخيارات…')}
            </p>
          )
        )}
      </div>
    </>
  );
}
