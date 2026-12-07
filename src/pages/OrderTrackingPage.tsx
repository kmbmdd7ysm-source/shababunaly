import type { FormEvent, ReactElement, ChangeEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { getMyOrders, lookupGuestOrder } from '../services/orders';
import {
  guestTrackingMessages,
  normalizeTrackingEmail,
  normalizeTrackingNumber,
  rememberGuestHandoff,
  saveGuestAccessToken,
} from '../utils/guestTracking';
import '../styles/tracking-lookup.css';
import Seo from '../components/common/Seo';
import PublicPageHeader from '../components/content/PublicPageHeader';
import '../styles/composition.css';
import '../styles/consumer-commerce.css';
import '../styles/account-tracking-premium.css';
import OrderCard, { type OrderLike } from '../components/account/OrderCard';

export default function OrderTrackingPage(): ReactElement {
  const { lang, pick } = useLanguage();
  const ot = {
    en: {
      label: 'Help',
      title: 'Order Tracking',
      sub: 'Track the status of your order.',
      orderNumber: 'Order number',
      email: 'Email',
      track: 'Track Order',
      contact: 'Contact Support',
    },
    ar: {
      label: 'المساعدة',
      title: 'تتبع الطلب',
      sub: 'تتبّع حالة طلبك.',
      orderNumber: 'رقم الطلب',
      email: 'البريد الإلكتروني',
      track: 'تتبّع الطلب',
      contact: 'تواصل مع الدعم',
    },
  }[lang];
  const auth = useAuth();
  const navigate = useNavigate();
  const numberInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const [orderNumber, setOrderNumber] = useState('');
  const [email, setEmail] = useState('');
  const [lookup, setLookup] = useState<{
    state: string;
    order: Record<string, unknown> | null;
    error: string | null;
  }>({ state: 'idle', order: null, error: null });
  const [ordersState, setOrdersState] = useState<{
    state: string;
    orders: unknown[];
    error: string | null;
  }>({ state: 'idle', orders: [], error: null });

  const load = useCallback(async () => {
    if (!auth.user) return;
    setOrdersState((current) => ({
      ...current,
      state: current.orders.length ? 'retrying' : 'loading',
    }));
    const result = await getMyOrders(auth.user.id);
    setOrdersState({
      state: String(result.state || 'ready'),
      orders: Array.isArray(result.orders) ? result.orders : [],
      error: result.error ? String(result.error) : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [auth.user?.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (lookup.state === 'loading') return;
    const number = normalizeTrackingNumber(orderNumber);
    const address = normalizeTrackingEmail(email);
    if (!number || !address) {
      setLookup({ state: 'invalid', order: null, error: null });
      (!number ? numberInput : emailInput).current?.focus();
      return;
    }
    setLookup({ state: 'loading', order: null, error: null });
    const result = await lookupGuestOrder(number, address);
    setLookup({
      state: String(result.state || 'error'),
      order: (result.order as Record<string, unknown> | null) || null,
      error: null,
    });
    if (result.source === 'cloud' && result.order) {
      const order = result.order as Record<string, unknown>;
      const token = typeof result.accessToken === 'string' ? result.accessToken : '';
      if (token) saveGuestAccessToken(number, token);
      else rememberGuestHandoff(order);
      navigate(`/order-tracking/${encodeURIComponent(number)}`, {
        state: token ? { accessToken: token } : null,
      });
    }
  };

  const message = guestTrackingMessages[lookup.state as keyof typeof guestTrackingMessages];
  return (
    <>
      <Seo title={ot.title || ''} description={ot.sub || ''} path="/order-tracking" noindex />
      <div className="tracking-lookup-header">
        <PublicPageHeader
          eyebrow={ot.label}
          title={ot.title}
          lede={ot.sub}
          trail={[{ label: ot.title || pick({ en: 'Order tracking', ar: 'تتبع الطلب' }) }]}
          figure={
            auth.user && ordersState.orders.length
              ? { value: ordersState.orders.length, label: pick({ en: 'orders', ar: 'طلب' }) }
              : null
          }
        />
      </div>
      <section className="cc-tracking tracking-lookup" data-locale={lang} key={lang}>
        <div className="cc-tracking__inner">
          {auth.user && (
            <section aria-labelledby="my-orders-title">
              <div className="section-heading-row">
                <h2 id="my-orders-title">{pick({ en: 'My Orders', ar: 'طلباتي' })}</h2>
                {['error', 'partial'].includes(ordersState.state) && (
                  <button
                    className="btn-secondary"
                    onClick={() => {
                      void load();
                    }}
                    disabled={ordersState.state === 'retrying'}
                  >
                    {ordersState.state === 'retrying'
                      ? pick({ en: 'Retrying…', ar: 'جارٍ إعادة المحاولة…' })
                      : pick({ en: 'Retry', ar: 'إعادة المحاولة' })}
                  </button>
                )}
              </div>
              {ordersState.state === 'loading' && (
                <p role="status">{pick({ en: 'Loading orders…', ar: 'جاري تحميل الطلبات…' })}</p>
              )}
              {ordersState.state === 'partial' && (
                <div className="notice notice--info" role="status">
                  {pick({
                    en: 'Cloud synchronization is temporarily unavailable. The local orders shown below may not include purchases from another device.',
                    ar: 'المزامنة السحابية غير متاحة مؤقتاً. قد لا تشمل الطلبات المحلية المعروضة أدناه المشتريات من جهاز آخر.',
                  })}
                </div>
              )}
              {ordersState.state === 'error' && (
                <div className="notice notice--info" role="alert">
                  <p>
                    {pick({
                      en: 'We could not load your orders. Please retry.',
                      ar: 'تعذر تحميل طلباتك. يرجى إعادة المحاولة.',
                    })}
                  </p>
                </div>
              )}
              {!['loading', 'error'].includes(ordersState.state) &&
                (ordersState.orders.length ? (
                  <div className="orders-list">
                    {ordersState.orders.map((order) => (
                      <OrderCard
                        key={String((order as Record<string, unknown>).id || '')}
                        order={order as OrderLike}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="notice notice--muted">
                    <p>{pick({ en: 'No orders yet.', ar: 'لا توجد طلبات حتى الآن.' })}</p>
                    <Link to="/shop">{pick({ en: 'Start shopping', ar: 'ابدأ التسوق' })}</Link>
                  </div>
                ))}
            </section>
          )}
          <section className="tracking-lookup__card" aria-labelledby="guest-lookup-title">
            <h2 id="guest-lookup-title">
              {pick({ en: 'Guest Order Lookup', ar: 'البحث عن طلب ضيف' })}
            </h2>
            <p>
              {pick({
                en: 'Enter your order number and checkout email. You don’t need an account.',
                ar: 'حط رقم الطلب والبريد اللي استخدمته عند الشراء. ما تحتاجش حساب.',
              })}
            </p>
            <form
              className="track-form"
              onSubmit={(event) => {
                void submit(event);
              }}
              noValidate
            >
              <label className="field" data-field="order-number">
                <span className="field__label">{ot.orderNumber}</span>
                <div className="field__control field__control--latin">
                  <input
                    ref={numberInput}
                    aria-invalid={
                      lookup.state === 'invalid' && !normalizeTrackingNumber(orderNumber)
                    }
                    value={orderNumber}
                    onChange={(event: ChangeEvent<HTMLInputElement>) =>
                      setOrderNumber(event.target.value)
                    }
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={40}
                    required
                  />
                </div>
              </label>
              <label className="field" data-field="email">
                <span className="field__label">{ot.email}</span>
                <div className="field__control field__control--latin">
                  <input
                    ref={emailInput}
                    aria-invalid={lookup.state === 'invalid' && !normalizeTrackingEmail(email)}
                    type="email"
                    maxLength={254}
                    value={email}
                    onChange={(event: ChangeEvent<HTMLInputElement>) =>
                      setEmail(event.target.value)
                    }
                    autoComplete="email"
                    required
                  />
                </div>
              </label>
              <button
                type="submit"
                className="btn-primary block"
                disabled={lookup.state === 'loading'}
              >
                {lookup.state === 'loading'
                  ? pick({ en: 'Checking…', ar: 'جارٍ التحقق…' })
                  : ot.track}
              </button>
            </form>
            {message && (
              <div className="notice notice--info tracking-lookup__notice" role="alert">
                {pick(message)}
              </div>
            )}
          </section>
          <p className="notice notice--muted sb-tracking-support">
            {pick({
              en: 'Tracking updates appear here as your order moves through confirmation, preparation and delivery.',
              ar: 'تظهر تحديثات الطلب هنا أثناء انتقاله من التأكيد إلى التجهيز ثم التسليم.',
            })}{' '}
            <Link to="/contact?type=order">{ot.contact}</Link>
          </p>
        </div>
      </section>
    </>
  );
}
