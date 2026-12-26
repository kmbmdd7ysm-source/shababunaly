import { bankConfirmation } from './checkout/bankConfirmation';
import GiftPayment, { type GiftSelection } from './checkout/GiftPayment';
import { savePrivateSession } from '../services/privateSession';
import type { ChangeEvent, ReactElement } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { useCatalog } from '../context/CatalogContext';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { createOrder } from '../services/orders';
import {
  checkoutOwner,
  guestContext,
  prepareCheckout,
  rememberCheckout,
  verifyCheckoutDetails,
} from '../services/checkoutRecovery';
import { SITE } from '../config';
import { resolveShipping, SHIPPING_MESSAGES } from '../config/shipping';
import { useCommerce } from '../context/CommerceContext';
import CheckoutContactStage from './checkout/CheckoutContactStage';
import CheckoutAddressStage from './checkout/CheckoutAddressStage';
import CheckoutPaymentStage from './checkout/CheckoutPaymentStage';
import Icon from '../components/icons/Icon';
import {
  getAddressRequirements,
  isCashEligibleCountry,
  isSupportedCountryCode,
  normalizeCountryCode,
} from '../data/countries';
import { isPaymentMethodConfigured, createCheckoutSession } from '../utils/payments';
import { trackCommerceEvent, trackEvent } from '../utils/analytics';
import Seo from '../components/common/Seo';
import SmartImage from '../components/common/SmartImage';
import EmptyState from '../components/common/EmptyState';
import '../styles/domain-account.css';
import '../styles/domain-commerce.css';
import '../styles/checkout.css';
import { listAddresses } from '../services/account/addressService';
import { reportClientError } from '../services/telemetry';
import '../styles/transact.css';
import '../styles/domain-misc.css';
import '../styles/domain-forms.css';
import '../styles/consumer-commerce.css';
import type { LocaleText } from '../types/i18n';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type CheckoutForm = {
  email: string;
  firstName: string;
  lastName: string;
  country: string;
  address: string;
  apartment: string;
  city: string;
  state: string;
  postal: string;
  phone: string;
};

export default function CheckoutPage(): ReactElement {
  const { t, pick, lang } = useLanguage();
  const checkout = (t.checkout || {}) as Record<string, string>;
  const cartCopy = (t.cart || {}) as Record<string, string>;
  const nav = (t.nav || {}) as Record<string, string>;
  const common = (t.common || {}) as Record<string, string>;
  const { capabilities, refresh } = useCatalog();
  const { items, subtotal, digitalOnly, hasPhysical, settleCheckout } = useCart();
  const { currency, countryCode, setCountryCode, convert, usdToLydRate, rateReady, policyVersion } =
    useCommerce();
  const auth = useAuth();
  const [form, setForm] = useState<CheckoutForm>({
    email: '',
    firstName: '',
    lastName: '',
    country: String(countryCode || ''),
    address: '',
    apartment: '',
    city: '',
    state: '',
    postal: '',
    phone: '',
  });
  const [agree, setAgree] = useState(false);
  const [choice, setPaymentMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [emailUpdates, setEmailUpdates] = useState(false);
  const [giftChoice, selectGift] = useState<{ scope: string; value: GiftSelection } | null>(null);

  const [cashPlan, setCashPlan] = useState('half');
  const [orderConfirmed, setOrderConfirmed] = useState<Record<string, unknown> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [savedAddresses, setSavedAddresses] = useState<Array<Record<string, unknown>>>([]);
  const [selectedAddressId, setSelectedAddressId] = useState('');
  const idempotencyRef = useRef('');
  const submitting = useRef(false);
  const scope = checkoutOwner(auth.user?.id);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const errorSummaryRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setForm((current) => ({
      ...current,
      email: String(auth.user?.email || ''),
      firstName: '',
      lastName: '',
      address: '',
      apartment: '',
      city: '',
      state: '',
      postal: '',
      phone: '',
    }));
    setAgree(false);
    setNotes('');
    setEmailUpdates(false);
    setPaymentMethod('');
    selectGift(null);
    setSavedAddresses([]);
    setSelectedAddressId('');
    setOrderConfirmed(null);
    setFailed('');
  }, [scope, auth.user?.email]);
  useEffect(() => {
    if (items.length) {
      const details = {
        value: subtotal,
        currency: SITE.currency,
        display_currency: currency,
        items: items.length,
      };
      trackEvent('begin_checkout', details);
      void trackCommerceEvent('checkout_started', details);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, []);

  const set = (key: string) => (event: ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));
  const fieldA11y = (key: string) => {
    const describedBy = errors[key] ? `checkout-${key}-error` : undefined;
    return {
      'aria-invalid': Boolean(errors[key]),
      ...(describedBy ? { 'aria-describedby': describedBy } : {}),
    };
  };
  const shippingCountryCode = isSupportedCountryCode(form.country)
    ? String(form.country).toUpperCase()
    : '';
  const addressRequirements = getAddressRequirements(shippingCountryCode);
  const isLibya = shippingCountryCode === 'LY';

  const reviewRequired = items.some((item) => item.unavailable);
  const closedMessage = pick({
    en: 'Orders are currently closed for this destination. Your bag is saved.',
    ar: 'الطلبات لهذه الوجهة متوقفة حالياً. سلّتك محفوظة.',
  });
  const hasReservation = items.some((item) => item.reservationAvailable === true);
  const wholesale = items.some((item) => item.purchaseMode === 'wholesale');
  const customOrder = items.some(
    (item) =>
      item.purchaseMode !== 'wholesale' &&
      item.deliveryProfile === 'custom' &&
      !item.reservationAvailable,
  );
  const stagedOrder = wholesale || customOrder;
  const largeEquipment = items.some((item) => item.largeEquipment);
  const allReady =
    items.length > 0 && items.every((item) => item.type !== 'product' || item.readyToShip);

  const immediateLibyaOrder = isLibya && allReady && !stagedOrder && !hasReservation;
  const allowManualPlanChoice = isLibya && (hasReservation || stagedOrder);
  const bankKind = wholesale
    ? 'wholesale'
    : customOrder
      ? 'custom'
      : hasReservation
        ? 'reservation'
        : 'ready';
  const bankConfigured =
    capabilities.bankCurrency === currency && capabilities.bankConfiguredKinds.includes(bankKind);
  const codEnabled = immediateLibyaOrder && capabilities.cod;
  const depositEnabled = allowManualPlanChoice && capabilities.checkout;
  const giftScope = JSON.stringify([
    scope,
    shippingCountryCode,
    currency,
    policyVersion,
    items.map((i) => [i.key, i.price, i.quantity, i.unavailable]),
  ]);
  const gift = giftChoice?.scope === giftScope ? giftChoice.value : null;

  const changeCountry = (nextCode: string) => {
    const normalized = String(normalizeCountryCode(nextCode) || '');
    setForm((current) => ({ ...current, country: normalized }));
    setCountryCode(normalized);
    setErrors((current) => {
      const next = { ...current };
      delete next.country;
      delete next.postal;
      delete next.state;
      return next;
    });
    setPaymentMethod('');
  };

  const applySavedAddress = (address: Record<string, unknown> | undefined) => {
    if (!address) return;
    setSelectedAddressId(String(address.id || ''));
    const nextCountry = String(normalizeCountryCode(String(address.country || countryCode)) || '');
    setForm((current) => ({
      ...current,
      firstName: String(address.first_name || current.firstName),
      lastName: String(address.last_name || current.lastName),
      country: nextCountry,
      address: String(address.address_line_1 || address.line1 || ''),
      apartment: String(address.address_line_2 || address.line2 || ''),
      city: String(address.city || ''),
      state: String(address.region || ''),
      postal: String(address.postal_code || ''),
      phone: String(address.phone || current.phone),
    }));
    setCountryCode(nextCountry);
    setPaymentMethod('');
  };

  // Only advertise providers backed by the same order authority.
  const onlineCardConfigured =
    capabilities.onlineMethods.includes('online_card') && isPaymentMethodConfigured('online_card');
  const libyanCardConfigured =
    capabilities.onlineMethods.includes('libyan_bank_card') &&
    isPaymentMethodConfigured('libyan_bank_card');

  useEffect(() => {
    let active = true;
    if (!auth.user?.id) {
      setSavedAddresses([]);
      return undefined;
    }
    listAddresses(String(auth.user.id))
      .then((rows) => {
        if (!active) return;
        const list = Array.isArray(rows) ? rows : [];
        setSavedAddresses(list);
        const preferred = list.find((row) => row.is_default) || list[0];
        if (preferred) applySavedAddress(preferred);
      })
      .catch(() => {
        if (active) setSavedAddresses([]);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [auth.user?.id]);

  const shipping = useMemo(
    () =>
      resolveShipping(shippingCountryCode, {
        hasPhysical,
        subtotalUsd: subtotal,
        usdToLydRate,
        largeEquipment,
        // Published wholesale SKUs have an authoritative price and follow
        // domestic shipping. Unpriced custom work still needs a quotation.
        customOrder,
        internationalRates: {},
      }),
    [shippingCountryCode, hasPhysical, subtotal, usdToLydRate, largeEquipment, customOrder],
  );
  const shippingQuoteRequired = shipping.status === 'quote_required';
  const bankAllowed =
    isLibya &&
    !shippingQuoteRequired &&
    hasPhysical &&
    items.every((item) => item.type === 'product') &&
    (immediateLibyaOrder || allowManualPlanChoice) &&
    capabilities.bankTransfer &&
    capabilities.bankKinds.includes(bankKind) &&
    (bankConfigured || capabilities.bankRequests);
  const shippingEstimate = shipping.canonicalAmount ?? 0;
  const total = subtotal + shippingEstimate;
  const deliveryProfile = stagedOrder
    ? 'custom'
    : isLibya && allReady && !hasReservation
      ? 'ready'
      : isLibya
        ? 'standard'
        : shippingQuoteRequired
          ? 'international_pending'
          : 'international';
  const displayRate = currency === 'LYD' ? usdToLydRate : 1;
  const minorSubtotal = Math.round(subtotal * 100 * displayRate);
  const minorShipping =
    currency === 'LYD'
      ? Math.round(Number(shipping.amount || 0) * 100)
      : Math.round(shippingEstimate * 100);
  const giftDebit = gift?.giftExpectedDebit ?? 0;
  const discount = gift?.giftExpectedDiscount ?? 0;
  const minorTotal = minorSubtotal + minorShipping - discount;
  const paidByGift = !!gift && giftDebit === minorTotal;
  const paymentMethod = !isLibya
    ? 'pending'
    : paidByGift
      ? 'gift'
      : choice ||
        (codEnabled
          ? 'cash'
          : depositEnabled
            ? 'cash_deposit'
            : bankAllowed
              ? 'bank_transfer'
              : 'pending');
  const manualPayment = ['cash', 'bank_transfer', 'cash_deposit', 'gift'].includes(paymentMethod);
  const channelOpen = isLibya
    ? capabilities.checkout &&
      ((paymentMethod === 'cash' && codEnabled) ||
        (paymentMethod === 'cash_deposit' && depositEnabled) ||
        (paymentMethod === 'bank_transfer' && bankAllowed) ||
        paidByGift ||
        (capabilities.onlineMethods.includes(paymentMethod) &&
          isPaymentMethodConfigured(paymentMethod)))
    : capabilities.internationalQuote;
  const paymentConfigured =
    manualPayment || (paymentMethod !== 'pending' && isPaymentMethodConfigured(paymentMethod));
  const canChoosePlan =
    allowManualPlanChoice &&
    !(
      paymentMethod === 'bank_transfer' &&
      bankConfigured &&
      capabilities.bankDepositPercent === 100
    );
  // prettier-ignore
  const paymentPlan = shippingQuoteRequired
    ? 'pending_shipping_quote'
    : manualPayment
      ? canChoosePlan && !paidByGift
        ? cashPlan
        : 'full'
      : 'full';
  const dueRatio = paymentPlan === 'half' ? 0.5 : paymentPlan === 'pending_shipping_quote' ? 0 : 1;
  const amountDueNow = Math.round(total * dueRatio * 100) / 100;

  const minorDue = Math.max(0, Math.round(minorTotal * dueRatio) - giftDebit);
  const exact = (minor: number) =>
    new Intl.NumberFormat(lang === 'ar' ? 'ar-LY-u-nu-latn' : 'en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minor / 100);

  const remainingBalance = Math.max(0, total - amountDueNow);

  const deliveryCopy =
    deliveryProfile === 'ready'
      ? SHIPPING_MESSAGES.ready
      : deliveryProfile === 'custom'
        ? SHIPPING_MESSAGES.custom
        : deliveryProfile === 'standard'
          ? SHIPPING_MESSAGES.standard
          : deliveryProfile === 'international'
            ? SHIPPING_MESSAGES.internationalConfigured
            : SHIPPING_MESSAGES.quoteRequired;

  const validate = () => {
    const next: Record<string, string> = {};
    if (!form.phone.trim())
      next.phone =
        checkout.requiredError || pick({ en: 'Enter a phone number.', ar: 'أدخل رقم الهاتف.' });
    if (!EMAIL_RE.test(form.email)) next.email = checkout.emailError || '';
    if (!digitalOnly) {
      (['firstName', 'lastName', 'country', 'address', 'city'] as const).forEach((key) => {
        if (!form[key].trim()) next[key] = checkout.requiredError || '';
      });
      if (!addressRequirements)
        next.country = pick({ en: 'Invalid country.', ar: 'الدولة غير صالحة.' });
      if (addressRequirements?.regionRequired && !form.state.trim())
        next.state = checkout.requiredError || '';
      if (addressRequirements?.postalCodeRequired && !form.postal.trim())
        next.postal = checkout.requiredError || '';
    }
    if (
      !shippingQuoteRequired &&
      !manualPayment &&
      (paymentMethod === 'pending' || !isPaymentMethodConfigured(paymentMethod))
    )
      next.payment = pick({
        en: 'No online payment method is currently available.',
        ar: 'لا توجد وسيلة دفع إلكتروني متاحة حاليًا.',
      });
    if (manualPayment && !isCashEligibleCountry(shippingCountryCode))
      next.payment = pick({
        en: 'Cash and bank transfer are available only for deliveries inside Libya.',
        ar: 'الكاش والحوالة المصرفية متاحان فقط للتوصيل داخل ليبيا.',
      });
    if (!rateReady && currency === 'LYD')
      next.shipping = pick({
        en: 'The exchange rate is temporarily unavailable.',
        ar: 'سعر الصرف غير متاح مؤقتًا.',
      });
    if (!channelOpen) next.cart = closedMessage;
    if (items.some((item) => item.unavailable))
      next.cart = pick({
        en: 'One or more cart items are no longer available. Remove them or choose another variant.',
        ar: 'منتج أو أكثر في السلة لم يعد متوفرًا. احذفه أو اختر خيارًا آخر.',
      });
    if (!agree) next.agree = checkout.termsError || '';
    setErrors(next);
    if (Object.keys(next).length) requestAnimationFrame(() => errorSummaryRef.current?.focus());
    return Object.keys(next).length === 0;
  };

  const savePendingOrder = async (payload: Record<string, unknown>) => {
    const now = new Date();
    const date = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
    const serial = String(Date.now() % 10_000_000).padStart(7, '0');
    const fallbackOrderNumber = `SHB-${date}-${serial}`;
    const requestedOrderStatus = shippingQuoteRequired
      ? 'pending_shipping_quote'
      : paymentMethod === 'cash'
        ? 'awaiting_cash_confirmation'
        : 'awaiting_payment';
    const requestedPaymentStatus = shippingQuoteRequired ? 'shipping_quote_pending' : 'pending';
    const payloadItems = Array.isArray(payload.items)
      ? (payload.items as Array<Record<string, unknown>>)
      : [];

    type ClientCheckoutItem = Record<string, unknown> & {
      quantity: number;
      name: string;
      purchaseMode: string;
      displayUnitPrice: number;
      displayLineTotal: number;
    };
    const clientItems: ClientCheckoutItem[] = payloadItems.map((item): ClientCheckoutItem => {
      const unitPrice = Number(item.unitPrice) || 0;
      const lineTotal = Number(item.lineTotal) || 0;
      return {
        ...item,
        quantity: Number(item.quantity) || 0,
        name: String(item.name || ''),
        purchaseMode: item.purchaseMode ? String(item.purchaseMode) : '',
        displayUnitPrice: Number(convert(unitPrice) ?? unitPrice),
        displayLineTotal: Number(convert(lineTotal) ?? lineTotal),
      };
    });

    const result = (await createOrder(
      {
        ...payload,
        policyVersion: policyVersion || 1,
        channelRevision: capabilities.channelRevision,
        ...(gift ?? {}),
        items: clientItems,
        email: form.email,
        userId: auth.user?.id || null,
        guestContext: auth.user?.id ? undefined : guestContext(),
        total,
        subtotal,
        shippingTotal: shippingEstimate,
        displaySubtotal: minorSubtotal / 100,
        displayShippingTotal: minorShipping / 100,
        displayTotal: minorTotal / 100,
        displayAmountDueNow: minorDue / 100,
        displayRemainingBalance: (minorTotal - minorDue - giftDebit) / 100,
        displayOutstandingBalance: minorTotal / 100,
        displayAmountPaid: 0,
        displayAmountRefunded: 0,
        canonicalCurrency: SITE.currency,
        displayCurrency: currency,
        paymentMethod,
        paymentPlan,
        amountDueNow,
        remainingBalance,
        paymentStatus: requestedPaymentStatus,
        orderStatus: requestedOrderStatus,
        fulfillmentStatus: 'unfulfilled',
        orderNumber: fallbackOrderNumber,
        createdAt: new Date().toISOString(),
        idempotencyKey: idempotencyRef.current,
        shippingQuoteRequired,
        deliveryProfile,
        shippingRate: {
          countryCode: shipping.countryCode || shippingCountryCode,
          amount: shipping.amount,
          currency: shipping.currency,
          originalAmount: shipping.originalRate?.amount ?? shipping.amount,
          originalCurrency: shipping.originalRate?.currency ?? shipping.currency,
          discountReason: shipping.discountReason || null,
          pendingQuote: shippingQuoteRequired,
        },
        taxTotal: 0,
        discountTotal: 0,
      } as Record<string, unknown>,
      { idempotencyKey: idempotencyRef.current, allowPending: true },
    )) as {
      order?: Record<string, unknown>;
      source?: string;
      notification?: string | null;
      accessToken?: string | null;
    };

    const trusted = (result?.order || {}) as Record<string, unknown>;
    if (result.source !== 'cloud' || !trusted.orderNumber) throw new Error('unverified_order');
    const confirmedNumber = String(trusted.orderNumber);
    const displayDueNow = Number(trusted.displayAmountDueNow);
    const displayRemaining = Number(trusted.displayRemainingBalance);
    const trustedQuoteRequired = Boolean(trusted.shippingQuoteRequired);
    const trustedPlan = String(trusted.paymentPlan);
    const trustedDeliveryProfile = String(trusted.deliveryProfile);
    const trustedOrderStatus = String(trusted.orderStatus);
    const trustedPaymentStatus = String(trusted.paymentStatus);
    const guestAccessToken = String(result?.accessToken || '').trim();
    return {
      number: confirmedNumber,
      bankPending: trusted.bankPending === true || !trusted.bank,
      bankStatus: trusted.bankStatus,
      bankReference: trusted.bankReference,
      paymentMethod: trusted.paymentMethod,
      displayCurrency: trusted.displayCurrency,
      accessToken: guestAccessToken || null,
      displayDueNow,
      displayRemaining,
      gift: trusted.gift,
      orderStatus: trustedOrderStatus,
      paymentStatus: trustedPaymentStatus,
      paymentPlan: trustedPlan,
      shippingQuoteRequired: trustedQuoteRequired,
      deliveryProfile: trustedDeliveryProfile,
      source: result?.source || 'local',
    };
  };

  const submit = async () => {
    if (submitting.current) return;
    setFailed('');
    if (!validate()) return;
    submitting.current = true;
    setBusy(true);
    try {
      const payload = {
        currency: SITE.currency,
        displayCurrency: currency,
        locale: lang,
        customer: {
          email: form.email,
          name: `${form.firstName} ${form.lastName}`.trim(),
          phone: form.phone,
        },
        shipping: digitalOnly
          ? {
              country: shippingCountryCode || String(countryCode || 'LY'),
              digital: true,
            }
          : {
              firstName: form.firstName,
              lastName: form.lastName,
              line1: form.address,
              notes,
              emailUpdates,
              country: shippingCountryCode,
              address: form.address,
              apartment: form.apartment,
              city: form.city,
              state: form.state,
              postal: form.postal,
            },
        items: items.map((item) => {
          const price = Number(item.price) || 0;
          const quantity = Number(item.quantity) || 0;
          return {
            id: item.id,
            type: item.type,
            sku: item.sku,
            slug: item.slug,
            productRevision: item.productRevision,
            variantKey: item.key,
            size: String(item.size || ''),
            color: String(item.color || ''),
            name: pick((item.name || '') as LocaleText),
            quantity,
            unitPrice: price,
            lineTotal: price * quantity,
            purchaseMode: item.purchaseMode || 'retail',
            readyToShip: Boolean(item.readyToShip),
            reservationAvailable: item.reservationAvailable === true,
            fulfillmentType: item.fulfillmentType,
            registrationId: item.registrationId || null,
          };
        }),
        totals: { subtotal, shipping: shippingEstimate, total, amountDueNow, remainingBalance },
        paymentMethod,
        paymentPlan,
        shippingQuoteRequired,
        deliveryProfile,
      };

      const snapshot = await prepareCheckout(items, scope, [
        form,
        notes,
        emailUpdates,
        gift,
        capabilities.channelRevision,
        policyVersion,
        currency,
        paymentMethod,
        paymentPlan,
        subtotal,
      ]);
      if (activeScope.current !== scope) return;
      idempotencyRef.current = snapshot.requestId;
      const confirmation = (await savePendingOrder(payload as Record<string, unknown>)) as Record<
        string,
        unknown
      >;
      if (activeScope.current !== scope) return;
      const number = String(confirmation.number);
      const { state: verified, bank } = await verifyCheckoutDetails(
        { ...snapshot, number },
        auth.user?.id || null,
      );
      if (activeScope.current !== scope) return;
      if (verified === 'unknown' || verified === 'cancelled' || verified === 'failed') {
        setFailed(
          pick({
            en: 'We could not confirm this checkout. Your bag is unchanged. Check the original account and order status before trying again.',
            ar: 'ما قدرناش نأكّد الطلب. سلّتك ما تغيّرتش. راجع الحساب الأصلي وحالة الطلب قبل ما تعاود المحاولة.',
          }),
        );
        return;
      }
      await rememberCheckout(snapshot, number);
      if (activeScope.current !== scope) return;
      if (confirmation.accessToken && !auth.user?.id) {
        await savePrivateSession(
          'shababuna-order-access:' + number,
          String(confirmation.accessToken),
        );
        if (activeScope.current !== scope) return;
      }
      trackEvent('order_created', {
        value: total,
        currency: SITE.currency,
        payment_method: paymentMethod,
        payment_plan: confirmation.paymentPlan,
        shipping_quote_required: confirmation.shippingQuoteRequired,
      });

      if (
        !confirmation.shippingQuoteRequired &&
        !manualPayment &&
        paymentConfigured &&
        confirmation.source === 'cloud'
      ) {
        try {
          const session = await createCheckoutSession({
            paymentMethod,
            orderNumber: confirmation.number,
            accountId: auth.user?.id || null,
            guestContext: auth.user?.id ? undefined : guestContext(),
            idempotencyKey: idempotencyRef.current,
            customerEmail: form.email,
          });
          if (activeScope.current !== scope) return;
          if (!session?.url) throw new Error('payment_session_missing');
          trackEvent('payment_session_opened', {
            payment_method: paymentMethod,
            value: amountDueNow,
            currency: SITE.currency,
          });
          window.location.href = session.url;
          return;
        } catch (paymentError) {
          if (activeScope.current !== scope) return;
          reportClientError(paymentError, { source: 'checkout_payment_session' });
          trackEvent('payment_failed', {
            payment_method: paymentMethod,
            stage: 'session_creation',
          });
          void trackCommerceEvent('payment_failed', {
            payment_method: paymentMethod,
            stage: 'session_creation',
            value: amountDueNow,
            currency: SITE.currency,
            items: items.length,
          });
          setFailed(
            pick({
              en: 'Your order was saved, but the payment page could not be opened. Use the order number to try again or contact Shababuna.',
              ar: 'تم حفظ طلبك، لكن تعذر فتح صفحة الدفع. استخدم رقم الطلب للمحاولة مرة أخرى أو تواصل مع شبابنا.',
            }),
          );
        }
      }

      trackEvent(
        confirmation.shippingQuoteRequired
          ? 'shipping_quote_order_created'
          : paymentMethod === 'cash'
            ? 'cash_order_confirmed'
            : paymentMethod === 'bank_transfer'
              ? 'bank_transfer_order_confirmed'
              : 'order_awaiting_payment',
        { value: total, currency: SITE.currency, payment_plan: confirmation.paymentPlan },
      );
      setOrderConfirmed({ ...confirmation, ...bank, verified });
      if (verified === 'paid' || verified === 'received' || verified === 'quote')
        settleCheckout(snapshot, number);
    } catch (error) {
      if (activeScope.current !== scope) return;
      void refresh({ quiet: true });
      reportClientError(error, { source: 'checkout_order_creation' });
      trackEvent('checkout_failed', {
        stage: 'trusted_order_creation',
        payment_method: paymentMethod,
      });
      void trackCommerceEvent('payment_failed', {
        payment_method: paymentMethod,
        stage: 'trusted_order_creation',
        value: total,
        currency: SITE.currency,
        items: items.length,
      });
      setFailed(
        pick({
          en: 'We could not verify the order, prices or stock. Your bag is saved. Refresh before trying again.',
          ar: 'تعذّر التحقق من الطلب أو الأسعار أو المخزون. سلّتك محفوظة، حدّث الصفحة وحاول مرة ثانية.',
        }),
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  if (items.length === 0 || orderConfirmed)
    return (
      <>
        <Seo
          title={String(checkout.title || '')}
          description={String(checkout.title || '')}
          path="/checkout"
          noindex
        />
        <section className="gw-checkout gw-checkout--terminal" aria-labelledby="gw-checkout-title">
          <div className="gw-checkout-inner">
            <div className="gw-checkout-head">
              <p className="gw-kicker">{nav.cart}</p>
              <h1 id="gw-checkout-title" className="gw-checkout-title">
                {checkout.title}
              </h1>
            </div>
            {orderConfirmed ? (
              <div className="order-confirmed">
                <span>
                  <Icon name="check" size={18} />
                </span>
                <h2>{pick({ en: 'Order received', ar: 'تم استلام طلبك' })}</h2>
                <p>
                  {pick({ en: 'Order number', ar: 'رقم الطلب' })}:{' '}
                  <strong>{String(orderConfirmed.number || '')}</strong>
                </p>
                <p>
                  {failed ||
                    (orderConfirmed.shippingQuoteRequired
                      ? pick(SHIPPING_MESSAGES.quoteRequired)
                      : orderConfirmed.paymentMethod === 'cash'
                        ? pick({
                            en: 'Pay the outstanding balance when your order arrives.',
                            ar: 'ادفع المبلغ المتبقي عند استلام طلبك.',
                          })
                        : orderConfirmed.paymentMethod === 'bank_transfer'
                          ? pick(
                              bankConfirmation(orderConfirmed, orderConfirmed.verified === 'paid'),
                            )
                          : orderConfirmed.paymentMethod === 'gift'
                            ? pick({
                                en: 'Paid with your gift card.',
                                ar: 'تم الدفع ببطاقة الهدية.',
                              })
                            : pick({
                                en: 'Staff will confirm the reservation after receiving the selected cash payment.',
                                ar: 'يؤكد الفريق الحجز بعد استلام الدفعة النقدية المختارة.',
                              }))}
                </p>
                {orderConfirmed.paymentMethod === 'bank_transfer' &&
                  Boolean(orderConfirmed.bankReference) && (
                    <p>
                      {pick({ en: 'Transfer reference', ar: 'مرجع الحوالة' })}{' '}
                      <bdi dir="ltr">{String(orderConfirmed.bankReference)}</bdi>
                    </p>
                  )}
                {!orderConfirmed.shippingQuoteRequired && (
                  <div className="payment-balance-card">
                    <div>
                      <span>
                        {orderConfirmed.paymentMethod === 'cash' &&
                        orderConfirmed.deliveryProfile === 'ready'
                          ? pick({ en: 'Pay on delivery', ar: 'الدفع عند الاستلام' })
                          : pick({ en: 'Due to confirm', ar: 'المطلوب للتأكيد' })}
                      </span>
                      <strong>
                        {(Number(orderConfirmed.displayDueNow) || 0).toFixed(2)}{' '}
                        {String(orderConfirmed.displayCurrency)}
                      </strong>
                    </div>
                    <div>
                      <span>{pick({ en: 'Remaining', ar: 'المتبقي' })}</span>
                      <strong>
                        {(Number(orderConfirmed.displayRemaining) || 0).toFixed(2)}{' '}
                        {String(orderConfirmed.displayCurrency)}
                      </strong>
                    </div>
                  </div>
                )}
                <div className="button-row">
                  <Link
                    to={`/order-tracking/${encodeURIComponent(String(orderConfirmed.number || ''))}`}
                    className="btn-primary"
                  >
                    {orderConfirmed.paymentMethod === 'bank_transfer' &&
                    !orderConfirmed.bankPending &&
                    orderConfirmed.verified !== 'paid' &&
                    orderConfirmed.bankStatus !== 'PAYMENT_EXPIRED' &&
                    orderConfirmed.bankStatus !== 'UNDER_REVIEW'
                      ? pick({ en: 'Transfer details & receipt', ar: 'بيانات الحوالة والإيصال' })
                      : pick({ en: 'Track Order', ar: 'تتبع الطلب' })}
                  </Link>
                  <Link to="/shop" className="btn-secondary">
                    {cartCopy.continue}
                  </Link>
                </div>
              </div>
            ) : (
              <EmptyState
                message={String(checkout.emptyCart || '')}
                action={{ label: String(cartCopy.startShopping || ''), to: '/shop' }}
              />
            )}
          </div>
        </section>
      </>
    );

  return (
    <>
      <Seo
        title={String(checkout.title || '')}
        description={String(checkout.title || '')}
        path="/checkout"
        noindex
      />

      {/* A COMMIT SEQUENCE, not a page with a hero. The masthead states where the
        visitor is and what remains; the form below is a numbered run of steps
        rather than an undifferentiated stack of fieldsets. */}
      <section className="gw-checkout" aria-labelledby="gw-checkout-title">
        <div className="gw-checkout-inner">
          <div className="gw-checkout-head">
            <p className="gw-kicker">{nav.cart}</p>
            <h1 id="gw-checkout-title" className="gw-checkout-title">
              {checkout.title}
            </h1>
            <p className="gw-checkout-assurance">{checkout.secureNote}</p>
          </div>

          {(reviewRequired || !channelOpen) && (
            <p role="status" className="cart-review">
              {reviewRequired
                ? pick({
                    en: 'Your bag has changed. Review prices and availability before continuing.',
                    ar: 'تغيّرت سلّتك. راجع الأسعار والتوفر قبل المتابعة.',
                  })
                : closedMessage}{' '}
              <Link to="/cart">{checkout.backToCart}</Link>
            </p>
          )}
          <div className="gw-checkout-body">
            <div className="checkout-main gw-checkout-steps">
              {!auth.user && (
                <div className="checkout-access">
                  <div>
                    <strong>{pick({ en: 'Checkout as guest', ar: 'أكمل كزائر' })}</strong>
                    <p>{pick({ en: 'No account is required.', ar: 'لا تحتاج إلى حساب.' })}</p>
                  </div>
                  <Link to="/account?mode=signup" className="btn-secondary">
                    {pick({ en: 'Create account / Sign in', ar: 'إنشاء حساب / تسجيل الدخول' })}
                  </Link>
                </div>
              )}
              {auth.user && (
                <div className="checkout-access">
                  <div>
                    <strong>{pick({ en: 'Signed in', ar: 'تم تسجيل الدخول' })}</strong>
                    <p>{auth.user.email}</p>
                  </div>
                  <Link to="/account" className="inline-link">
                    {pick({ en: 'Manage account', ar: 'إدارة الحساب' })}
                  </Link>
                </div>
              )}

              <form
                className="checkout-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
                noValidate
              >
                {Object.keys(errors).length > 0 && (
                  <div
                    ref={errorSummaryRef}
                    className="notice notice--error checkout-error-summary"
                    role="alert"
                    aria-live="assertive"
                    tabIndex={-1}
                  >
                    <strong>
                      {pick({
                        en: 'Fix the highlighted fields before continuing.',
                        ar: 'صحح الحقول المحددة قبل المتابعة.',
                      })}
                    </strong>
                    <ul>
                      {Object.entries(errors).map(([key, message]) => (
                        <li key={key}>{message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {errors.cart && (
                  <div className="notice notice--error" role="alert">
                    <p>{errors.cart}</p>
                  </div>
                )}
                <CheckoutContactStage
                  pick={pick}
                  form={form}
                  errors={errors}
                  setField={set}
                  fieldA11y={fieldA11y}
                />

                {!digitalOnly && (
                  <CheckoutAddressStage
                    pick={pick}
                    form={form}
                    errors={errors}
                    setField={set}
                    fieldA11y={fieldA11y}
                    checkout={checkout}
                    isLibya={isLibya}
                    savedAddresses={savedAddresses}
                    selectedAddressId={selectedAddressId}
                    applySavedAddress={applySavedAddress}
                    changeCountry={changeCountry}
                  />
                )}

                <label className="field">
                  <span>
                    {pick({
                      en: 'Delivery area, directions or notes (optional)',
                      ar: 'منطقة التسليم أو وصف العنوان أو ملاحظات (اختياري)',
                    })}
                  </span>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={emailUpdates}
                    onChange={(e) => setEmailUpdates(e.target.checked)}
                  />
                  {pick({
                    en: 'Email me order updates when available',
                    ar: 'أرغب في تلقي تحديثات الطلب عبر البريد عند توفرها',
                  })}
                </label>
                {isLibya && capabilities.checkout && (
                  <GiftPayment
                    key={giftScope}
                    currency={currency === 'LYD' ? 'LYD' : 'USD'}
                    merchandise={minorSubtotal}
                    shipping={minorShipping}
                    disabled={busy}
                    onChange={(value) => selectGift(value ? { scope: giftScope, value } : null)}
                    eligible={Math.min(
                      minorSubtotal,
                      Math.round(
                        items
                          .filter((i) => i.purchaseMode !== 'wholesale')
                          .reduce((sum, i) => sum + Number(i.price) * Number(i.quantity), 0) *
                          100 *
                          displayRate,
                      ),
                    )}
                  />
                )}
                {!paidByGift && (
                  <CheckoutPaymentStage
                    codEnabled={codEnabled}
                    bankAllowed={bankAllowed}
                    bankPending={!bankConfigured}
                    depositEnabled={depositEnabled}
                    pick={pick}
                    isLibya={isLibya}
                    paymentMethod={paymentMethod}
                    setPaymentMethod={setPaymentMethod}
                    cashPlan={cashPlan}
                    setCashPlan={setCashPlan}
                    onlineCardConfigured={onlineCardConfigured}
                    libyanCardConfigured={libyanCardConfigured}
                    stagedOrder={stagedOrder}
                    shippingQuoteRequired={shippingQuoteRequired}
                    allowManualPlanChoice={canChoosePlan}
                    immediateDelivery={immediateLibyaOrder}
                    reservationOrder={hasReservation}
                  />
                )}

                <div
                  className={`checkout-context-card${shippingQuoteRequired ? ' is-pending' : ''}`}
                >
                  <span className="checkout-context-card__icon" aria-hidden="true">
                    <Icon
                      name={
                        shippingQuoteRequired
                          ? 'alert'
                          : deliveryProfile === 'ready'
                            ? 'check'
                            : 'orders'
                      }
                      size={20}
                    />
                  </span>
                  <span className="checkout-context-card__copy">
                    <strong>
                      {shippingQuoteRequired
                        ? pick({ en: 'Shipping quote required', ar: 'يحتاج تسعير الشحن' })
                        : deliveryProfile === 'ready'
                          ? pick({ en: 'Ready for delivery', ar: 'جاهز للتسليم' })
                          : hasReservation
                            ? pick({ en: 'Reservation order', ar: 'طلب بالحجز' })
                            : stagedOrder
                              ? pick({ en: 'Made to order', ar: 'تصنيع حسب الطلب' })
                              : pick({ en: 'Delivery', ar: 'التوصيل' })}
                    </strong>
                    <small>
                      {shippingQuoteRequired
                        ? pick({
                            en: 'Place the order now. We confirm the shipping price before collecting payment.',
                            ar: 'أرسل الطلب الآن. نؤكد سعر الشحن قبل تحصيل أي دفع.',
                          })
                        : hasReservation
                          ? pick({
                              en: 'Reservation delivery in Libya is estimated at 14–18 days after confirmation.',
                              ar: 'مدة توصيل الحجز داخل ليبيا متوقعة خلال 14–18 يومًا بعد التأكيد.',
                            })
                          : stagedOrder
                            ? manualPayment && paymentPlan === 'full'
                              ? pick({
                                  en: 'Payment follows the confirmed order terms; production starts only after approval.',
                                  ar: 'يتم الدفع حسب شروط الطلب المؤكدة، ولا يبدأ الإنتاج إلا بعد الاعتماد.',
                                })
                              : pick({
                                  en: 'The required deposit and remaining balance follow the approved quote for this order.',
                                  ar: 'تتبع الدفعة المطلوبة والرصيد المتبقي عرض السعر المعتمد لهذا الطلب.',
                                })
                            : pick(deliveryCopy)}
                    </small>
                  </span>
                </div>

                {errors.payment && (
                  <div className="form-error" role="alert">
                    {errors.payment}
                  </div>
                )}
                {errors.shipping && (
                  <div className="form-error" role="alert">
                    {errors.shipping}
                  </div>
                )}
                <label className="field-check">
                  <input
                    type="checkbox"
                    checked={agree}
                    onChange={(event) => setAgree(event.target.checked)}
                    aria-invalid={Boolean(errors.agree)}
                    aria-describedby={errors.agree ? 'checkout-agree-error' : undefined}
                  />
                  <span>
                    {checkout.terms}{' '}
                    <Link to="/terms" className="inline-link">
                      {nav.terms}
                    </Link>
                  </span>
                </label>
                {errors.agree && (
                  <span id="checkout-agree-error" className="form-error" role="status">
                    {errors.agree}
                  </span>
                )}
                {failed && (
                  <div className="notice notice--info" role="alert">
                    {failed}
                  </div>
                )}
                <button
                  type="submit"
                  className="btn-primary block checkout-submit"
                  disabled={
                    busy || !channelOpen || reviewRequired || (!rateReady && currency === 'LYD')
                  }
                >
                  {busy
                    ? checkout.processing
                    : shippingQuoteRequired
                      ? pick({
                          en: 'Request a shipping quote',
                          ar: 'طلب عرض سعر الشحن',
                        })
                      : paymentMethod === 'bank_transfer'
                        ? `${pick({ en: 'Confirm transfer order', ar: 'تأكيد طلب الحوالة' })} · ${exact(minorDue)}`
                        : !manualPayment && paymentConfigured
                          ? `${checkout.pay} · ${exact(minorDue)}`
                          : `${pick({ en: 'Confirm Order', ar: 'تأكيد الطلب' })} · ${exact(minorDue)}`}
                </button>
                <p className="summary-note">
                  {paymentMethod === 'online_card' || paymentMethod === 'libyan_bank_card'
                    ? pick({
                        en: 'Card details are never stored on Shababuna. Card processing is completed by the connected payment provider.',
                        ar: 'لا يتم تخزين بيانات البطاقة داخل شبابنا. تتم معالجة البطاقة عبر مزود الدفع المرتبط.',
                      })
                    : shippingQuoteRequired
                      ? pick({
                          en: 'No payment is collected until the shipping quote is confirmed.',
                          ar: 'لا يتم تحصيل أي دفع قبل تأكيد سعر الشحن.',
                        })
                      : paymentMethod === 'bank_transfer'
                        ? pick({
                            en: 'After the order is created, Shababuna confirms the transfer amount and reference for this order.',
                            ar: 'بعد تسجيل الطلب يؤكد شبابنا مبلغ الحوالة ومرجع الدفع الخاص بالطلب.',
                          })
                        : pick({
                            en: 'Your selected payment method is confirmed before the order is finalized.',
                            ar: 'يتم تأكيد طريقة الدفع المختارة قبل إتمام الطلب.',
                          })}
                </p>
                <Link to="/cart" className="link-btn">
                  <Icon name="back" size={18} /> {checkout.backToCart}
                </Link>
              </form>
            </div>

            <aside className="checkout-summary">
              <h2 className="summary-title">{checkout.summary}</h2>
              <ul className="summary-items">
                {items.map((item) => {
                  const price = Number(item.price) || 0;
                  const quantity = Number(item.quantity) || 0;
                  return (
                    <li key={String(item.key)} className="summary-item">
                      <div className="summary-item-media">
                        <SmartImage
                          src={String(item.image || '')}
                          alt={pick((item.name || '') as LocaleText)}
                        />
                        <span className="summary-item-qty">{quantity}</span>
                      </div>
                      <div className="summary-item-name">
                        <span>{pick((item.name || '') as LocaleText)}</span>
                        {item.size && item.size !== 'OS' ? (
                          <small>{String(item.size)}</small>
                        ) : null}
                        {item.reservationAvailable === true ? (
                          <small>{pick({ en: 'Reservation', ar: 'حجز' })}</small>
                        ) : item.purchaseMode === 'wholesale' ? (
                          <small>{pick({ en: 'Wholesale', ar: 'جملة' })}</small>
                        ) : null}
                      </div>
                      <span className="summary-item-price">
                        {exact(Math.round(price * quantity * 100 * displayRate))}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="summary-row">
                <span>{cartCopy.subtotal}</span>
                <span>{exact(minorSubtotal)}</span>
              </div>
              <div className="summary-row">
                <span>{cartCopy.shipping}</span>
                <span>
                  {shippingQuoteRequired
                    ? pick({ en: 'Pending quote', ar: 'قيد التسعير' })
                    : shipping.status === 'physical_paid'
                      ? exact(minorShipping)
                      : common.free}
                </span>
              </div>
              {gift && (
                <>
                  <div className="summary-row">
                    <span>{pick({ en: 'Gift card discount', ar: 'خصم بطاقة الهدية' })}</span>
                    <span>−{exact(discount)}</span>
                  </div>
                  <div className="summary-row">
                    <span>{pick({ en: 'Gift card payment', ar: 'الدفع ببطاقة الهدية' })}</span>
                    <span>−{exact(giftDebit)}</span>
                  </div>
                </>
              )}
              <div className="summary-row total">
                <span>{cartCopy.total}</span>
                <span>
                  {shippingQuoteRequired
                    ? pick({ en: 'Pending shipping', ar: 'بانتظار الشحن' })
                    : exact(minorTotal)}
                </span>
              </div>
              <div className="payment-balance-card">
                <div>
                  <span>
                    {paymentMethod === 'cash'
                      ? pick({ en: 'Pay on delivery', ar: 'الدفع عند الاستلام' })
                      : manualPayment
                        ? pick({ en: 'Due to confirm', ar: 'المطلوب للتأكيد' })
                        : pick({ en: 'Due now', ar: 'المطلوب الآن' })}
                  </span>
                  <strong>{shippingQuoteRequired ? '—' : exact(minorDue)}</strong>
                </div>
                <div>
                  <span>{pick({ en: 'Remaining', ar: 'المتبقي' })}</span>
                  <strong>
                    {shippingQuoteRequired ? '—' : exact(minorTotal - minorDue - giftDebit)}
                  </strong>
                </div>
              </div>
              {isLibya && (
                <p className="summary-note">
                  {SHIPPING_MESSAGES.announcement[lang] || SHIPPING_MESSAGES.announcement.en}
                </p>
              )}
            </aside>
          </div>
        </div>
      </section>
    </>
  );
}
