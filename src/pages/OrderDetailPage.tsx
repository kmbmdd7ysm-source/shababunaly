import { orderLineProduct } from '../utils/orderLineProduct';
import BankTransfer from '../components/account/BankTransfer';
import ShippingQuote from '../components/account/ShippingQuote';
import { readPrivateSession, savePrivateSession } from '../services/privateSession';
import OrderShipments from '../components/account/OrderShipments';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { getOrderDetails } from '../services/orders';
import { retryOrderPayment } from '../services/paymentRecovery';
import { presentOrderStatus } from '../services/orderStatus';
import Seo from '../components/common/Seo';
import PublicPageHeader from '../components/content/PublicPageHeader';
import Icon from '../components/icons/Icon';
import '../styles/composition.css';
import '../styles/account-tracking-premium.css';
import '../styles/order-line-photo.css';

const payableStatuses = new Set(['pending', 'partially_paid', 'failed']);
const payableOrderStatuses = new Set(['awaiting_payment', 'received', 'final_payment_required']);

function orderVariantLabel(value: unknown, lang: string): string {
  if (!value) return '';

  let source: unknown = value;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        source = JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    } else {
      return trimmed;
    }
  }

  if (!source || typeof source !== 'object' || Array.isArray(source)) return '';

  const variant = source as Record<string, unknown>;
  const size = String(variant.size || variant.Size || '').trim();
  const color = String(
    variant.colorway || variant.colourway || variant.color || variant.colour || '',
  ).trim();
  const style = String(variant.style || variant.option || '').trim();
  const parts: string[] = [];

  if (size) parts.push(`${lang === 'ar' ? 'المقاس' : 'Size'} ${size}`);
  if (color && !/^(listed[-_ ]?colorway|default|standard)$/i.test(color)) {
    parts.push(color);
  }
  if (style && !parts.includes(style)) parts.push(style);

  return parts.join(' · ');
}

type OrderDetailState = {
  state: string;
  order: Record<string, unknown> | null;
  error: unknown;
  accessToken?: string;
};

export default function OrderDetailPage(): ReactElement {
  const auth = useAuth();
  const { orderNumber } = useParams();
  return (
    <VerifiedDetail
      key={String(orderNumber) + ':' + (auth.loading ? 'loading' : auth.user?.id || 'guest')}
    />
  );
}

function VerifiedDetail(): ReactElement {
  const { orderNumber = '' } = useParams();
  const auth = useAuth();
  const { pick, lang } = useLanguage();
  const storageKey = `shababuna-order-access:${orderNumber}`;
  const [accessToken, setAccessToken] = useState('');
  const [email, setEmail] = useState('');
  const [state, setState] = useState<OrderDetailState>({
    state: 'loading',
    order: null,
    error: null,
  });
  const [paymentState, setPaymentState] = useState({ busy: false, message: '', error: false });
  const revision = useRef(0);

  const load = useCallback(
    async ({
      verifiedEmail = '',
      token = accessToken,
    }: { verifiedEmail?: string; token?: string } = {}) => {
      // A read that started before a receipt submission must not overwrite its
      // verification result with an old bank destination or balance.
      const request = ++revision.current;
      setState((current) => ({ ...current, state: 'loading' }));
      const detailQuery: {
        orderNumber?: string;
        userId?: string | null;
        email?: string;
        turnstileToken?: string;
        accessToken?: string;
      } = { orderNumber };
      if (auth.user?.id) detailQuery.userId = String(auth.user.id);
      if (verifiedEmail) detailQuery.email = verifiedEmail;
      const credential =
        token || (!verifiedEmail && !auth.user?.id ? await readPrivateSession(storageKey) : '');
      if (credential && !auth.user?.id) detailQuery.accessToken = credential;
      const result = (await getOrderDetails(detailQuery)) as OrderDetailState & {
        accessToken?: string;
      };
      if (request !== revision.current) return;
      if (!auth.user?.id && credential && result.state === 'not-found') {
        setAccessToken('');
        setState({ state: 'verification-required', order: null, error: null });
        return;
      }
      if (!auth.user?.id && result.accessToken) {
        setAccessToken(String(result.accessToken));
        await savePrivateSession(storageKey, String(result.accessToken));
      } else if (!auth.user?.id && result.order && credential) {
        setAccessToken(credential);
      }
      setState({
        state: String(result.state || 'error'),
        order: (result.order as Record<string, unknown> | null) || null,
        error: result.error ?? null,
      });
    },
    [accessToken, auth.user?.id, orderNumber, storageKey],
  );

  useEffect(() => {
    if (!auth.loading && !state.order) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [auth.loading, auth.user?.id, orderNumber]);

  const hasVerifiedOrder = Boolean(state.order && state.state !== 'loading');
  useEffect(() => {
    if (auth.loading || !hasVerifiedOrder) return undefined;
    let active = true;
    const verifiedEmail = String(state.order?.email || auth.user?.email || email || '');
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      const request = ++revision.current;
      const result = await getOrderDetails({
        orderNumber,
        userId: auth.user?.id ? String(auth.user.id) : null,
        email: verifiedEmail,
        accessToken,
      });
      if (!active || request !== revision.current) return;
      if (!result.order) {
        setState((current) =>
          result.state === 'error' && current.order
            ? {
                ...current,
                order: { ...current.order, centerVisionSynced: false },
              }
            : {
                state: auth.user?.id ? String(result.state) : 'verification-required',
                order: null,
                error: null,
              },
        );
      } else {
        setState((current) => ({
          ...current,
          state: 'success',
          order: result.order as Record<string, unknown>,
          error: null,
        }));
      }
    };
    // Guest lookups share a limit of ten per 15 minutes. Leave room for
    // opening the order and refreshing it after a receipt or quote update.
    const interval = setInterval(
      () => {
        void refresh();
      },
      auth.user?.id ? 30_000 : 180_000,
    );
    return () => {
      active = false;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- track order identity, not changing snapshot objects
  }, [
    auth.loading,
    auth.user?.id,
    auth.user?.email,
    orderNumber,
    accessToken,
    hasVerifiedOrder,
    email,
  ]);

  const order = state.order;
  const createdAt = Date.parse(String(order?.createdAt));
  const payment = presentOrderStatus('payment', order?.paymentStatus, lang);
  const status = presentOrderStatus('order', order?.orderStatus, lang);
  const fulfillment = presentOrderStatus('fulfillment', order?.fulfillmentStatus, lang);
  const reference = orderNumber.trim().toUpperCase();
  const canRetryPayment = Boolean(
    order &&
    order.orderNumber === reference &&
    order.paymentMethod &&
    !['cash', 'gift', 'bank_transfer', 'cash_deposit', 'cash_on_delivery', 'cod'].includes(
      String(order.paymentMethod),
    ) &&
    payableStatuses.has(String(order.paymentStatus || '')) &&
    payableOrderStatuses.has(String(order.orderStatus || '')) &&
    !order.shippingQuoteRequired &&
    Number(order.amountDueNow || order.outstandingBalance || 0) > 0,
  );

  const payNow = async () => {
    setPaymentState({ busy: true, message: '', error: false });
    try {
      const result = await retryOrderPayment({
        orderNumber: reference,
        accessToken,
      });
      setPaymentState({
        busy: false,
        message: pick({ en: 'Secure checkout is opening…', ar: 'جاري فتح صفحة الدفع الآمنة…' }),
        error: false,
      });
      globalThis.location.assign(result.url);
    } catch (error) {
      const providerMissing =
        error instanceof Error && error.message === 'payment_provider_not_connected';
      setPaymentState({
        busy: false,
        error: true,
        message: providerMissing
          ? pick({
              en: 'Online payment is temporarily unavailable. Your order remains saved; contact support to complete payment.',
              ar: 'الدفع الإلكتروني غير متاح مؤقتًا. طلبك ما زال محفوظًا؛ تواصل مع الدعم لإكمال الدفع.',
            })
          : pick({
              en: 'Payment could not be started. No additional order was created. Try again or contact support.',
              ar: 'تعذر بدء الدفع. لم يتم إنشاء طلب إضافي. حاول مرة أخرى أو تواصل مع الدعم.',
            }),
      });
    }
  };

  return (
    <>
      <Seo
        title={pick({ en: 'Order Details', ar: 'تفاصيل الطلب' })}
        path={`/order-tracking/${encodeURIComponent(orderNumber)}`}
        noindex
      />
      <PublicPageHeader
        eyebrow={pick({ en: 'Order', ar: 'الطلب' })}
        title={pick({ en: 'Order Details', ar: 'تفاصيل الطلب' })}
        trail={[
          { label: pick({ en: 'Order Tracking', ar: 'تتبع الطلب' }), to: '/order-tracking' },
          { label: pick({ en: 'Order Details', ar: 'تفاصيل الطلب' }) },
        ]}
        figure={{ value: orderNumber, label: pick({ en: 'reference', ar: 'المرجع' }) }}
      />
      {/* A DESK, matching the tracking lookup it follows: one narrow measured
          column, because reading an order is a single focused task. */}
      <section className="gw-desk">
        <div className="gw-desk-inner">
          {state.state === 'loading' && (
            <p role="status">{pick({ en: 'Loading order…', ar: 'جارٍ تحميل الطلب…' })}</p>
          )}
          {state.state === 'verification-required' && (
            <form
              className="track-form"
              onSubmit={(event) => {
                event.preventDefault();
                void load({ verifiedEmail: email, token: '' });
              }}
            >
              <p>
                {pick({
                  en: 'Enter the same email used at checkout to open this order.',
                  ar: 'أدخل نفس البريد المستخدم عند الدفع لفتح هذا الطلب.',
                })}
              </p>
              <label className="field">
                <span>{pick({ en: 'Order email', ar: 'بريد الطلب' })}</span>
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  required
                />
              </label>
              <button className="btn-primary" type="submit" disabled={!email.trim()}>
                {pick({ en: 'Open Order', ar: 'فتح الطلب' })}
              </button>
            </form>
          )}
          {['not-found', 'error', 'invalid'].includes(state.state) && (
            <div className="notice notice--info" role="alert">
              <p>
                {state.state === 'not-found'
                  ? pick({
                      en: 'This order was not found or you do not have permission to view it.',
                      ar: 'لم يتم العثور على هذا الطلب أو لا تملك صلاحية عرضه.',
                    })
                  : pick({
                      en: 'Order details are temporarily unavailable.',
                      ar: 'تفاصيل الطلب غير متاحة مؤقتاً.',
                    })}
              </p>
              <button className="btn-secondary" onClick={() => void load()}>
                {pick({ en: 'Retry', ar: 'إعادة المحاولة' })}
              </button>
            </div>
          )}
          {order && (
            <article className="order-detail">
              <div className="order-detail-head">
                <div>
                  <p className="section-label">{pick({ en: 'Order number', ar: 'رقم الطلب' })}</p>
                  <h2>
                    <bdi dir="ltr">{String(order.orderNumber || '')}</bdi>
                  </h2>
                  {Number.isFinite(createdAt) && (
                    <time dateTime={String(order.createdAt)}>
                      {new Intl.DateTimeFormat(lang === 'ar' ? 'ar' : 'en', {
                        dateStyle: 'long',
                      }).format(createdAt)}
                    </time>
                  )}
                </div>
              </div>
              {order.centerVisionSynced === false && (
                <p role="status">
                  {pick({
                    en: 'Live tracking is unavailable. The last saved status is shown.',
                    ar: 'التتبّع المباشر مش متاح توا. المعروض آخر حالة محفوظة.',
                  })}
                </p>
              )}
              {Boolean(order.verifiedAt) && (
                <p className="order-detail-verified">
                  {pick({ en: 'Last verified', ar: 'آخر تحقّق' })}{' '}
                  <time dateTime={String(order.verifiedAt)}>
                    {new Date(String(order.verifiedAt)).toLocaleString(
                      lang === 'ar' ? 'ar-LY' : 'en',
                    )}
                  </time>
                </p>
              )}
              <dl className="order-detail-status">
                <div>
                  <dt>{pick({ en: 'Order status', ar: 'حالة الطلب' })}</dt>
                  <dd>{status.label}</dd>
                </div>
                <div>
                  <dt>{pick({ en: 'Payment status', ar: 'حالة الدفع' })}</dt>
                  <dd>{payment.label}</dd>
                </div>
                <div>
                  <dt>{pick({ en: 'Fulfillment status', ar: 'حالة التنفيذ' })}</dt>
                  <dd>{fulfillment.label}</dd>
                </div>
                <OrderShipments
                  lang={lang === 'ar' ? 'ar' : 'en'}
                  shipment={order.shipment}
                  shipments={order.shipments}
                />
                {!order.shippingQuoteRequired && (
                  <>
                    <div>
                      <dt>{pick({ en: 'Payment method', ar: 'طريقة الدفع' })}</dt>
                      <dd>
                        {['cash', 'cash_on_delivery', 'cod'].includes(
                          String(order.paymentMethod || ''),
                        )
                          ? pick({ en: 'Cash on Delivery', ar: 'الدفع عند الاستلام' })
                          : order.paymentMethod === 'bank_transfer'
                            ? pick({ en: 'Bank Transfer', ar: 'حوالة مصرفية' })
                            : order.paymentMethod === 'cash_deposit'
                              ? pick({ en: 'Advance cash payment', ar: 'دفعة نقدية مسبقة' })
                              : order.paymentMethod === 'gift'
                                ? pick({ en: 'Gift card', ar: 'بطاقة هدية' })
                                : order.paymentMethod === 'libyan_bank_card'
                                  ? pick({ en: 'Libyan bank card', ar: 'بطاقة مصرفية ليبية' })
                                  : pick({ en: 'Online payment', ar: 'الدفع الإلكتروني' })}
                      </dd>
                    </div>
                    <div>
                      <dt>{pick({ en: 'Paid', ar: 'المدفوع' })}</dt>
                      <dd>
                        {(Number(order.displayAmountPaid ?? order.amountPaid) || 0).toFixed(2)}{' '}
                        {String(order.displayCurrency || order.currency || '')}
                      </dd>
                    </div>
                    <div>
                      <dt>{pick({ en: 'Outstanding balance', ar: 'الرصيد غير المدفوع' })}</dt>
                      <dd>
                        {(
                          Number(order.displayOutstandingBalance ?? order.outstandingBalance) || 0
                        ).toFixed(2)}{' '}
                        {String(order.displayCurrency || order.currency || '')}
                      </dd>
                    </div>
                    <div>
                      <dt>
                        {['cash', 'cash_on_delivery', 'cod'].includes(
                          String(order.paymentMethod || ''),
                        ) && String(order.deliveryProfile || '') === 'ready'
                          ? pick({ en: 'Pay on delivery', ar: 'الدفع عند الاستلام' })
                          : pick({ en: 'Due now', ar: 'المستحق الآن' })}
                      </dt>
                      <dd>
                        {(Number(order.displayAmountDueNow ?? order.amountDueNow) || 0).toFixed(2)}{' '}
                        {String(order.displayCurrency || order.currency || '')}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
              <BankTransfer
                order={order}
                accountId={auth.user?.id ? String(auth.user.id) : null}
                accessToken={accessToken}
                refresh={() => load({ verifiedEmail: accessToken ? '' : email })}
              />
              {canRetryPayment && (
                <section className="payment-recovery-card" aria-labelledby="payment-recovery-title">
                  <h2 id="payment-recovery-title">
                    {pick({ en: 'Complete payment', ar: 'إكمال الدفع' })}
                  </h2>
                  <p>
                    {pick({
                      en: 'This starts a new secure payment session for the same trusted order. It does not create a duplicate order.',
                      ar: 'يفتح هذا جلسة دفع آمنة جديدة لنفس الطلب الموثوق ولا ينشئ طلبًا مكررًا.',
                    })}
                  </p>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={paymentState.busy}
                    onClick={() => {
                      void payNow();
                    }}
                  >
                    {paymentState.busy
                      ? pick({ en: 'Opening…', ar: 'جارٍ الفتح…' })
                      : pick({ en: 'Pay Now / Retry Payment', ar: 'ادفع الآن / أعد محاولة الدفع' })}
                  </button>
                  {paymentState.message && (
                    <p
                      className={paymentState.error ? 'form-status error' : 'form-status'}
                      role={paymentState.error ? 'alert' : 'status'}
                    >
                      {paymentState.message}
                    </p>
                  )}
                </section>
              )}
              <h2>{pick({ en: 'Items', ar: 'العناصر' })}</h2>
              <ul className="order-detail-items">
                {(Array.isArray(order.items)
                  ? (order.items as Array<Record<string, unknown>>)
                  : []
                ).map((item, index) => {
                  const unit = Number(item.displayUnitPrice ?? item.unitPrice) || 0;
                  const line = Number(item.displayLineTotal ?? item.lineTotal) || 0;
                  const matched = orderLineProduct(item);
                  const variantLabel = orderVariantLabel(item.variant ?? matched, lang);
                  return (
                    <li key={`${String(item.id || item.sku || index)}-${index}`}>
                      <div className="order-detail-item__icon" aria-hidden="true">
                        {matched ? (
                          <img src={matched.image} width="40" height="40" alt="" />
                        ) : (
                          <Icon name="bag" size={21} strokeWidth={1.75} />
                        )}
                      </div>
                      <div>
                        <strong>{String(item.name || '')}</strong>
                        {variantLabel ? <small>{variantLabel}</small> : null}
                        {matched ? (
                          <small>
                            <bdi dir="ltr">{String(item.sku)}</bdi>
                          </small>
                        ) : null}
                      </div>
                      <span className="order-detail-item__quantity">
                        {Number(item.quantity) || 0} × {unit.toFixed(2)}{' '}
                        {String(order.displayCurrency || '')}
                      </span>
                      <strong className="order-detail-item__total">
                        {line.toFixed(2)} {String(order.displayCurrency || '')}
                      </strong>
                    </li>
                  );
                })}
              </ul>
              {order.shippingQuoteRequired === true ? (
                <ShippingQuote
                  number={orderNumber}
                  accountId={auth.user?.id ? String(auth.user.id) : null}
                  accessToken={accessToken}
                  refreshOrder={() => load({ verifiedEmail: accessToken ? '' : email })}
                />
              ) : (
                <dl className="order-totals">
                  <div>
                    <dt>{pick({ en: 'Subtotal', ar: 'المجموع الفرعي' })}</dt>
                    <dd>
                      {(Number(order.displaySubtotal ?? order.subtotal) || 0).toFixed(2)}{' '}
                      {String(order.displayCurrency || '')}
                    </dd>
                  </div>
                  <div>
                    <dt>{pick({ en: 'Shipping', ar: 'الشحن' })}</dt>
                    <dd>
                      {(Number(order.displayShippingTotal ?? order.shippingTotal) || 0).toFixed(2)}{' '}
                      {String(order.displayCurrency || '')}
                    </dd>
                  </div>
                  <div>
                    <dt>{pick({ en: 'Total', ar: 'الإجمالي' })}</dt>
                    <dd>
                      {(Number(order.displayTotal ?? order.total) || 0).toFixed(2)}{' '}
                      {String(order.displayCurrency || '')}
                    </dd>
                  </div>
                </dl>
              )}
            </article>
          )}
          <Link className="link-btn" to="/order-tracking">
            <Icon name="back" size={16} strokeWidth={1.8} />
            {pick({ en: 'Back to Order Tracking', ar: 'العودة إلى تتبع الطلب' })}
          </Link>
        </div>
      </section>
    </>
  );
}
