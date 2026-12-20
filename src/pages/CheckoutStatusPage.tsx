import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import {
  checkoutOwner,
  guestContext,
  outcome,
  pendingCheckout,
  type Outcome,
} from '../services/checkoutRecovery';
import Seo from '../components/common/Seo.tsx';
import Icon from '../components/icons/Icon';
import '../styles/composition.css';

const titles = {
  unknown: { en: 'Order not verified', ar: 'لم نتمكن من التحقق من الطلب' },
  cancelled: { en: 'Payment cancelled', ar: 'تم إلغاء الدفع' },
  received: { en: 'Order received', ar: 'تم استلام طلبك' },
  paid: { en: 'Payment verified', ar: 'تم تأكيد الدفع' },
  quote: { en: 'Awaiting shipping quote', ar: 'في انتظار عرض سعر الشحن' },
  pending: { en: 'Awaiting payment', ar: 'في انتظار الدفع' },
  deposit: { en: 'Awaiting deposit', ar: 'في انتظار الدفعة الأولى' },
  processing: { en: 'Payment processing', ar: 'الدفع قيد المعالجة' },
  failed: { en: 'Payment unsuccessful', ar: 'لم تتم عملية الدفع' },
};

export default function CheckoutStatusPage({ status = 'success' }) {
  const { pick } = useLanguage();
  const { settleCheckout, hydrated } = useCart();
  const auth = useAuth();
  const accountId = auth.user?.id || null;
  const owner = checkoutOwner(accountId);
  const [params] = useSearchParams();
  const ref = params.get('ref') || '';
  const [result, setResult] = useState<{
    state: Outcome;
    owner: string;
    number: string;
    ref: string;
  } | null>(null);
  const cancelled = status === 'cancelled';
  useEffect(() => {
    setResult(null);
    if (cancelled || auth.loading || !hydrated) return;
    const pending = pendingCheckout(owner);
    if (!pending || !ref || pending.number !== ref) return;
    const controller = new AbortController();
    async function verify() {
      if (!pending) return;
      try {
        const response = await fetch('/api/checkout-verification', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderNumber: pending.number,
            requestId: pending.requestId,
            accountId,
            guestContext: accountId ? undefined : guestContext(),
          }),
        });
        if (!response.ok) return;
        const state = outcome(await response.json(), pending.number);
        if (controller.signal.aborted || state === 'unknown') return;
        setResult({ owner, state, number: pending.number, ref });
        if (state === 'paid' || state === 'received') settleCheckout(pending, pending.number);
      } catch {
        /* Verification can be retried via order tracking. */
      }
    }
    void verify();
    return () => controller.abort();
  }, [accountId, auth.loading, cancelled, hydrated, owner, ref, settleCheckout]);
  const verified =
    !cancelled && !auth.loading && result?.owner === owner && result.ref === ref ? result : null;
  const state = cancelled ? 'cancelled' : verified?.state || 'unknown';
  const success = state === 'received' || state === 'paid';
  const title = pick(titles[state]);
  return (
    <>
      <Seo
        title={title}
        description=""
        path={cancelled ? '/checkout/cancelled' : '/checkout/success'}
        noindex
      />
      <section className="gw-terminal" data-outcome={success ? 'ok' : 'warn'} aria-live="polite">
        <div className="gw-terminal-inner">
          <span
            className={'gw-terminal-mark ' + (success ? 'is-ok' : 'is-warn')}
            aria-hidden="true"
          >
            <Icon name={success ? 'check' : 'alert'} size={34} strokeWidth={2.2} />
          </span>
          <span className="gw-terminal-rule" aria-hidden="true" />
          <h1 className="gw-terminal-title">{title}</h1>
          <p className="gw-terminal-copy">
            {state === 'received'
              ? pick({ en: 'Awaiting cash confirmation.', ar: 'في انتظار تأكيد الدفع النقدي.' })
              : state === 'paid'
                ? pick({ en: 'You can track your order below.', ar: 'تقدر تتابع طلبك من هنا.' })
                : pick({
                    en: 'Your bag is unchanged. Check the order status before trying again.',
                    ar: 'سلّتك ما تغيّرتش. راجع حالة الطلب قبل ما تعاود المحاولة.',
                  })}
          </p>
          {verified && (
            <p className="gw-terminal-ref">
              <bdi dir="ltr">{verified.number}</bdi>
            </p>
          )}
          <div className="gw-terminal-actions">
            <Link
              className="gw-btn gw-btn--primary"
              to={'/order-tracking' + (verified ? '/' + verified.number : '')}
            >
              {pick({ en: 'Track order', ar: 'تتبّع الطلب' })}
            </Link>
            <Link className="gw-btn gw-btn--secondary" to={success ? '/shop' : '/cart'}>
              {success
                ? pick({ en: 'Shop', ar: 'المتجر' })
                : pick({ en: 'View bag', ar: 'عرض السلّة' })}
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
