type Row = Record<string, unknown>;

const STORAGE_KEY = 'shababuna-orders-v4';
const LEGACY_KEYS = ['shababuna-orders-v3', 'shababuna-orders-v2'];
const MAX_ORDERS = 50;
const SCHEMA_VERSION = 4;
const allowLocalOrderStorage = false;
const clean = (value: unknown = ''): string => String(value ?? '').trim();
const emailKey = (value: unknown = ''): string => clean(value).toLowerCase();
const safeNumber = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
const newId = (): string =>
  globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const createIdempotencyKey = (): string => newId();

function storageAvailable() {
  try {
    const key = '__shababuna_order_storage_test__';
    sessionStorage.setItem(key, '1');
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function normalizeOrder(order: Row = {}): Row {
  // Only a locally created draft can use the device clock. An invented update
  // time on an old delivery would reopen its return window on every reload.
  const draftTime = order.source === 'cloud' ? null : new Date().toISOString();
  const shippingSummary = (order.shippingSummary ||
    order.shipping_summary ||
    order.shipping ||
    {}) as Row;
  const currency = clean(order.currency || order.canonicalCurrency || 'USD').toUpperCase();
  const displayCurrency = clean(
    order.displayCurrency ||
      order.display_currency ||
      shippingSummary.displayCurrency ||
      shippingSummary.display_currency ||
      order.currency ||
      'USD',
  ).toUpperCase();
  const canonicalShippingTotal = Math.max(
    0,
    safeNumber(order.shippingTotal ?? order.shipping_total),
  );
  const originalShippingAmount = Math.max(
    0,
    safeNumber(
      (order.shippingRate as Row | undefined)?.originalAmount ??
        (order.shipping_rate as Row | undefined)?.original_amount,
    ),
  );
  const canonicalSubtotalForRate = Math.max(0, safeNumber(order.subtotal));
  const canonicalTotalForRate = Math.max(0, safeNumber(order.total));
  const storedDisplaySubtotalForRate = Math.max(
    0,
    safeNumber(
      order.displaySubtotal ??
        order.display_subtotal ??
        shippingSummary.displaySubtotal ??
        shippingSummary.display_subtotal,
    ),
  );
  const storedDisplayTotalForRate = Math.max(
    0,
    safeNumber(
      order.displayTotal ??
        order.display_total ??
        shippingSummary.displayTotal ??
        shippingSummary.display_total,
    ),
  );
  const inferredDisplayRate =
    displayCurrency !== currency && canonicalSubtotalForRate > 0 && storedDisplaySubtotalForRate > 0
      ? storedDisplaySubtotalForRate / canonicalSubtotalForRate
      : displayCurrency !== currency && canonicalTotalForRate > 0 && storedDisplayTotalForRate > 0
        ? storedDisplayTotalForRate / canonicalTotalForRate
        : displayCurrency !== currency && canonicalShippingTotal > 0 && originalShippingAmount > 0
          ? originalShippingAmount / canonicalShippingTotal
          : 1;
  // Modern split tenders supply exact display amounts. For example a 100 LYD
  // balance after an 800 LYD gift can coincide with the original 100 USD price.
  const needsLegacyDisplayRepair = (displayValue: unknown, canonicalValue: unknown): boolean =>
    order.giftExpectedDebit === undefined &&
    order.gift == null &&
    displayCurrency !== currency &&
    inferredDisplayRate > 1.01 &&
    Math.abs(safeNumber(displayValue) - safeNumber(canonicalValue)) < 0.01;
  const repairedDisplayValue = (displayValue: unknown, canonicalValue: unknown): number =>
    needsLegacyDisplayRepair(displayValue, canonicalValue)
      ? safeNumber(canonicalValue) * inferredDisplayRate
      : safeNumber(displayValue);
  // Older receipts may omit totals, but their canonical and display values
  // must still refer to the same line and the same installment.
  const canonicalLineTotal = (item: Row): number =>
    Math.max(
      0,
      safeNumber(
        item.lineTotal ??
          item.line_total ??
          safeNumber(item.unitPrice ?? item.unit_price ?? item.price) *
            Math.max(1, Math.trunc(safeNumber(item.quantity) || 1)),
      ),
    );
  const remainingBalance = Math.max(
    0,
    safeNumber(
      order.remainingBalance ??
        order.remaining_balance ??
        Math.max(
          0,
          safeNumber(order.outstandingBalance ?? order.outstanding_balance) -
            safeNumber(order.amountDueNow ?? order.amount_due_now),
        ),
    ),
  );
  const suppliedDisplayBalance =
    order.displayRemainingBalance ??
    order.display_remaining_balance ??
    shippingSummary.displayRemainingBalance ??
    shippingSummary.display_remaining_balance;
  const items = Array.isArray(order.items)
    ? (order.items as Row[]).map((item: Row) => ({
        id: item.id || item.productId || item.product_id || null,
        type: item.type || item.fulfillment_type || null,
        fulfillmentType: item.fulfillmentType || item.fulfillment_type || null,
        registrationId: item.registrationId || item.registration_id || null,
        purchaseMode: clean(item.purchaseMode || item.purchase_mode || 'retail').toLowerCase(),
        customizable: Boolean(item.customizable || item.isCustom || item.is_custom),
        readyToShip: Boolean(item.readyToShip ?? item.ready_to_ship),
        reservationAvailable: Boolean(item.reservationAvailable ?? item.reservation_available),
        sku: item.sku || null,
        slug: item.slug,
        productRevision: item.productRevision,
        variantId:
          item.variantId ||
          item.variant_id ||
          ((item.id || item.productId || item.product_id) && item.sku
            ? `${item.id || item.productId || item.product_id}:${item.sku}`
            : item.sku || null),
        name:
          item.name != null && typeof item.name === 'object'
            ? String((item.name as Row).en || (item.name as Row).ar || '')
            : clean(item.name || item.product_name),
        variant: item.variant || item.variant_snapshot || null,
        quantity: Math.max(1, Math.trunc(safeNumber(item.quantity) || 1)),
        unitPrice: Math.max(0, safeNumber(item.unitPrice ?? item.unit_price ?? item.price)),
        displayUnitPrice: Math.max(
          0,
          repairedDisplayValue(
            item.displayUnitPrice ??
              item.display_unit_price ??
              safeNumber(item.unitPrice ?? item.unit_price ?? item.price) * inferredDisplayRate,
            item.unitPrice ?? item.unit_price ?? item.price,
          ),
        ),
        displayLineTotal: Math.max(
          0,
          repairedDisplayValue(
            item.displayLineTotal ??
              item.display_line_total ??
              canonicalLineTotal(item) * inferredDisplayRate,
            canonicalLineTotal(item),
          ),
        ),
        lineTotal: canonicalLineTotal(item),
      }))
    : [];
  return {
    bank: order.bank,
    bankPending: order.bankPending === true || order.bankStatus === 'AWAITING_BANK_INSTRUCTIONS',
    bankStatus: clean(order.bankStatus),
    bankReference: clean(order.bankReference || order.transfer_reference),
    bankDeadline: clean(order.bankDeadline),
    transfer_receipts: order.transfer_receipts,
    gift: order.gift,
    schemaVersion: SCHEMA_VERSION,
    id: order.id || newId(),
    idempotencyKey: clean(order.idempotencyKey || order.idempotency_key || newId()),
    orderNumber: clean(order.orderNumber || order.order_number),
    userId: order.userId || order.user_id || null,
    email: emailKey(
      order.email ||
        order.customerEmail ||
        order.customer_email ||
        (order.customer as Row | undefined)?.email,
    ),
    createdAt: order.createdAt || order.created_at || draftTime,
    updatedAt: order.updatedAt || order.updated_at || draftTime,
    currency,
    displayCurrency,
    subtotal: Math.max(0, safeNumber(order.subtotal)),
    displaySubtotal: Math.max(
      0,
      repairedDisplayValue(
        order.displaySubtotal ??
          order.display_subtotal ??
          shippingSummary.displaySubtotal ??
          shippingSummary.display_subtotal ??
          safeNumber(order.subtotal) * inferredDisplayRate,
        order.subtotal,
      ),
    ),
    shippingTotal: canonicalShippingTotal,
    displayShippingTotal: Math.max(
      0,
      repairedDisplayValue(
        order.displayShippingTotal ??
          order.display_shipping_total ??
          shippingSummary.displayShippingTotal ??
          shippingSummary.display_shipping_total ??
          canonicalShippingTotal * inferredDisplayRate,
        canonicalShippingTotal,
      ),
    ),
    taxTotal: Math.max(0, safeNumber(order.taxTotal ?? order.tax_total)),
    discountTotal: Math.max(0, safeNumber(order.discountTotal ?? order.discount_total)),
    total: Math.max(0, safeNumber(order.total)),
    displayTotal: Math.max(
      0,
      repairedDisplayValue(
        order.displayTotal ??
          order.display_total ??
          shippingSummary.displayTotal ??
          shippingSummary.display_total ??
          safeNumber(order.total) * inferredDisplayRate,
        order.total,
      ),
    ),
    paymentMethod: clean(
      shippingSummary.manualPaymentMethod ||
        shippingSummary.manual_payment_method ||
        order.paymentMethod ||
        order.payment_method ||
        'cash_on_delivery',
    ),
    paymentPlan: clean(order.paymentPlan || order.payment_plan || 'full'),
    amountPaid: Math.max(0, safeNumber(order.amountPaid ?? order.amount_paid)),
    displayAmountPaid: Math.max(
      0,
      repairedDisplayValue(
        order.displayAmountPaid ??
          order.display_amount_paid ??
          shippingSummary.displayAmountPaid ??
          shippingSummary.display_amount_paid ??
          safeNumber(order.amountPaid ?? order.amount_paid) * inferredDisplayRate,
        order.amountPaid ?? order.amount_paid,
      ),
    ),
    amountRefunded: Math.max(0, safeNumber(order.amountRefunded ?? order.amount_refunded)),
    displayAmountRefunded: Math.max(
      0,
      repairedDisplayValue(
        order.displayAmountRefunded ??
          order.display_amount_refunded ??
          shippingSummary.displayAmountRefunded ??
          shippingSummary.display_amount_refunded ??
          safeNumber(order.amountRefunded ?? order.amount_refunded) * inferredDisplayRate,
        order.amountRefunded ?? order.amount_refunded,
      ),
    ),
    amountDueNow: Math.max(
      0,
      safeNumber(order.amountDueNow ?? order.amount_due_now ?? order.total),
    ),
    displayAmountDueNow: Math.max(
      0,
      repairedDisplayValue(
        order.displayAmountDueNow ??
          order.display_amount_due_now ??
          shippingSummary.displayAmountDueNow ??
          shippingSummary.display_amount_due_now ??
          safeNumber(order.amountDueNow ?? order.amount_due_now ?? order.total) *
            inferredDisplayRate,
        order.amountDueNow ?? order.amount_due_now ?? order.total,
      ),
    ),
    outstandingBalance: Math.max(
      0,
      safeNumber(
        order.outstandingBalance ??
          order.outstanding_balance ??
          order.remainingBalance ??
          order.remaining_balance,
      ),
    ),
    displayOutstandingBalance: Math.max(
      0,
      repairedDisplayValue(
        order.displayOutstandingBalance ??
          order.display_outstanding_balance ??
          shippingSummary.displayOutstandingBalance ??
          shippingSummary.display_outstanding_balance ??
          safeNumber(
            order.outstandingBalance ??
              order.outstanding_balance ??
              order.remainingBalance ??
              order.remaining_balance,
          ) * inferredDisplayRate,
        order.outstandingBalance ??
          order.outstanding_balance ??
          order.remainingBalance ??
          order.remaining_balance,
      ),
    ),
    remainingBalance,
    displayRemainingBalance:
      suppliedDisplayBalance == null
        ? remainingBalance * inferredDisplayRate
        : Math.max(
            0,
            repairedDisplayValue(
              suppliedDisplayBalance,
              order.remainingBalance ??
                order.remaining_balance ??
                order.outstandingBalance ??
                order.outstanding_balance,
            ),
          ),
    depositRequired: Boolean(order.depositRequired ?? order.deposit_required),
    paymentStage: clean(order.paymentStage || order.payment_stage || 'initial'),
    paymentProvider: clean(order.paymentProvider || order.payment_provider),
    paymentReference: clean(order.paymentReference || order.payment_reference),
    lastPaymentAt: order.lastPaymentAt || order.last_payment_at || null,
    lastRefundAt: order.lastRefundAt || order.last_refund_at || null,
    deliveredAt: order.deliveredAt || order.delivered_at || null,
    paymentExpiresAt: order.paymentExpiresAt || order.payment_expires_at || null,
    shippingQuoteExpiresAt: order.shippingQuoteExpiresAt || order.shipping_quote_expires_at || null,
    shippingQuoteRequired: Boolean(order.shippingQuoteRequired ?? order.shipping_quote_required),
    deliveryProfile: clean(order.deliveryProfile || order.delivery_profile || 'standard'),
    paymentStatus: clean(order.paymentStatus || order.payment_status || 'pending').toLowerCase(),
    orderStatus: clean(order.orderStatus || order.order_status || 'received').toLowerCase(),
    fulfillmentStatus: clean(
      order.fulfillmentStatus || order.fulfillment_status || 'unfulfilled',
    ).toLowerCase(),
    shipment: order.shipment || null,
    shipments: Array.isArray(order.shipments) ? order.shipments.slice(0, 50) : [],
    verifiedAt: order.verifiedAt || null,
    centerVisionSynced: Boolean(order.verifiedAt),
    customer: order.customer || {},
    shipping: order.shipping || order.shipping_summary || null,
    shippingRate: order.shippingRate || order.shipping_rate || null,
    items,
    source: order.source || 'local',
    syncState: order.syncState || 'local-only',
  };
}

function parseStored(raw: string | null): Row[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Row).orders)
      ? ((parsed as Row).orders as unknown[])
      : [];
  return list.filter(Boolean).map((entry) => normalizeOrder(entry as Row));
}

export function readLocalOrders(): { orders: unknown[]; error?: unknown } {
  if (!allowLocalOrderStorage) return { orders: [], error: null };
  if (!storageAvailable()) return { orders: [], error: new Error('storage_unavailable') };
  try {
    let orders = parseStored(sessionStorage.getItem(STORAGE_KEY));
    if (!orders.length) {
      for (const legacy of LEGACY_KEYS) {
        const migrated = parseStored(sessionStorage.getItem(legacy));
        if (migrated.length) {
          orders = migrated;
          writeLocalOrders(orders);
          break;
        }
      }
    }
    return { orders, error: null };
  } catch (error) {
    return { orders: [], error: new Error('storage_corrupted', { cause: error }) };
  }
}

export function writeLocalOrders(orders: unknown[]): { ok: boolean; error?: unknown } {
  if (!allowLocalOrderStorage)
    return { ok: false, error: new Error('local_order_storage_disabled') };
  if (!storageAvailable()) return { ok: false, error: new Error('storage_unavailable') };
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, orders: orders.slice(0, MAX_ORDERS) }),
    );
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error };
  }
}

function saveLocal(order: Row) {
  const current = readLocalOrders();
  const duplicate = current.orders.find((item) => {
    const row = item as Row;
    return (
      row.idempotencyKey === order.idempotencyKey ||
      (Boolean(order.orderNumber) && row.orderNumber === order.orderNumber)
    );
  });
  if (duplicate) return { order: duplicate as Row, duplicate: true, error: current.error };
  const write = writeLocalOrders([order, ...current.orders]);
  return { order, duplicate: false, error: write.error || current.error };
}

async function invokeOrderApi(body: Row) {
  try {
    const response = await fetch('/api/order-intake', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Row;
    if (!response.ok) {
      return {
        data: null,
        error: new Error(String(data.error || `order_api_failed:${response.status}`)),
      };
    }
    return { data, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

export async function createOrder(input: unknown, options: Row = {}): Promise<Row> {
  const inputRow = (input && typeof input === 'object' ? input : {}) as Row;
  const candidate = normalizeOrder({
    ...inputRow,
    idempotencyKey: inputRow.idempotencyKey || options.idempotencyKey,
  });
  const candidateItems = Array.isArray(candidate.items) ? (candidate.items as Row[]) : [];
  if (!candidate.orderNumber || !candidate.email || !candidateItems.length) {
    throw new Error('invalid_order');
  }

  if (options.cloud !== false) {
    const payload = {
      idempotencyKey: candidate.idempotencyKey,
      accountId: inputRow.userId || null,
      policyVersion: inputRow.policyVersion,
      channelRevision: inputRow.channelRevision,
      giftCode: inputRow.giftCode,
      giftExpectedDebit: inputRow.giftExpectedDebit,
      giftExpectedDiscount: inputRow.giftExpectedDiscount,
      guestContext: inputRow.guestContext,
      currency: candidate.currency,
      paymentMethod: candidate.paymentMethod,
      email: candidate.email,
      shipping: {
        ...((candidate.shipping && typeof candidate.shipping === 'object'
          ? candidate.shipping
          : {}) as Row),
        paymentPlan: candidate.paymentPlan,
        shippingQuoteRequired: candidate.shippingQuoteRequired,
        deliveryProfile: candidate.deliveryProfile,
        displayCurrency: candidate.displayCurrency,
        displaySubtotal: candidate.displaySubtotal,
        displayShippingTotal: candidate.displayShippingTotal,
        displayTotal: candidate.displayTotal,
        displayAmountDueNow: candidate.displayAmountDueNow,
        displayRemainingBalance: candidate.displayRemainingBalance,
        displayOutstandingBalance: candidate.displayOutstandingBalance,
        displayAmountPaid: candidate.displayAmountPaid,
        displayAmountRefunded: candidate.displayAmountRefunded,
        customer: candidate.customer,
        allReadyToShip: candidate.deliveryProfile === 'ready',
      },
      items: candidateItems.map((item: Row) => ({
        productId: item.id,
        slug: item.slug,
        productRevision: item.productRevision,
        variantId: item.sku ? `${item.id}:${item.sku}` : `${item.type}:${item.id}`,
        quantity: item.quantity,
        priceMinor: Math.round(Number(item.unitPrice) * 100),
        preorder: item.reservationAvailable === true,
        registrationId: item.registrationId || null,
        purchaseMode: item.purchaseMode || 'retail',
      })),
    };

    const cloud = await invokeOrderApi(payload);
    if (!cloud.error && cloud.data?.order) {
      const serverOrder = cloud.data.order as Row;
      if (
        !/^SHB-\d{8}-\d{7}$/.test(String(serverOrder.order_number)) ||
        !Array.isArray(serverOrder.order_items) ||
        !serverOrder.order_items.length
      )
        throw new Error('cloud_order_creation_failed');
      const order = mapCloudOrder({
        ...serverOrder,
        user_id: inputRow.userId || null,
        idempotency_key: candidate.idempotencyKey,
      });
      if (allowLocalOrderStorage) saveLocal(order);
      return {
        order,
        source: 'cloud',
        duplicate: Boolean(cloud.data.duplicate),
        warning: null,
        notification: cloud.data.notification || null,
        accessToken: cloud.data.guestAccessToken || cloud.data.accessToken || null,
        centerVision: cloud.data.centerVision || null,
      };
    }

    // A device-local record is not an accepted order. Do not confirm manual
    // payment or a shipping quote before durable server persistence succeeds.
    // The caller retains the idempotency key and cart for a safe retry.
    throw new Error('cloud_order_creation_failed', {
      cause: cloud.error || new Error('persisted_order_missing'),
    });
  }

  const local = saveLocal({ ...candidate, source: 'local', syncState: 'local-only' });
  if (local.error && !local.order) throw local.error;
  return {
    order: local.order,
    source: 'local',
    duplicate: local.duplicate,
    warning: local.error ? 'local_storage_issue' : null,
  };
}

function mapCloudOrder(row: Row) {
  return normalizeOrder({
    ...row,
    orderNumber: row.order_number,
    idempotencyKey: row.idempotency_key,
    userId: row.user_id,
    email: row.customer_email,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    displayCurrency: row.display_currency || row.displayCurrency || row.currency,
    displaySubtotal: row.display_subtotal ?? row.displaySubtotal,
    displayShippingTotal: row.display_shipping_total ?? row.displayShippingTotal,
    displayTotal: row.display_total ?? row.displayTotal,
    shippingTotal: row.shipping_total,
    taxTotal: row.tax_total,
    discountTotal: row.discount_total,
    paymentMethod: row.payment_method,
    paymentPlan: row.payment_plan,
    amountPaid: row.amount_paid,
    amountRefunded: row.amount_refunded,
    amountDueNow: row.amount_due_now,
    outstandingBalance: row.outstanding_balance,
    remainingBalance: row.remaining_balance,
    depositRequired: row.deposit_required,
    paymentStage: row.payment_stage,
    paymentProvider: row.payment_provider,
    paymentReference: row.payment_reference,
    lastPaymentAt: row.last_payment_at,
    lastRefundAt: row.last_refund_at,
    deliveredAt: row.delivered_at,
    paymentExpiresAt: row.payment_expires_at,
    shippingQuoteExpiresAt: row.shipping_quote_expires_at,
    shippingQuoteRequired: row.shipping_quote_required,
    deliveryProfile: row.delivery_profile,
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    fulfillmentStatus: row.fulfillment_status,
    customer: row.customer_summary || row.customer || {},
    shipping: row.shipping_summary,
    items: row.order_items || row.items_snapshot || [],
    source: 'cloud',
    syncState: 'synced',
  });
}

export type HistoryQuery = { page?: number; snapshot?: number; legacy?: boolean; number?: string };
export async function getMyOrders(userId: string, query: HistoryQuery = {}) {
  const params = new URLSearchParams({ page: String(query.page || 1) });
  if (query.snapshot !== undefined) params.set('snapshot', String(query.snapshot));
  if (query.legacy) params.set('legacy', '1');
  if (query.number) params.set('number', query.number);
  try {
    if (!userId) throw new Error('authentication_required');
    const response = await fetch('/api/customer-orders?' + params, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = (await response.json()) as Row;
    if (!response.ok || !Array.isArray(data.orders)) throw new Error('orders_unavailable');
    const orders = (data.orders as Row[])
      .filter((row) => row.user_id === userId)
      .map(mapCloudOrder);
    return {
      state: data.unavailable ? 'partial' : 'success',
      orders,
      source: 'cloud',
      error: null,
      total: Number(data.total ?? orders.length),
      snapshot: Number(data.snapshot ?? 0),
      page: Number(data.page || 1),
      legacy: Boolean(data.legacy),
      hasLegacy: Boolean(data.hasLegacy),
    };
  } catch (error) {
    return {
      state: 'error',
      orders: [] as Row[],
      source: 'cloud',
      error,
      total: 0,
      page: 1,
      snapshot: 0,
      legacy: false,
      hasLegacy: false,
    };
  }
}

async function withCenterVisionStatus(
  order: Row | null,
  verifiedEmail: string,
): Promise<Row | null> {
  if (!order) return null;
  if (!verifiedEmail) return order;
  const stale = { ...order, centerVisionSynced: false };
  try {
    const response = await fetch('/api/center-vision-order-lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify({
        orderNumber: clean(order.orderNumber || order.order_number),
        email: emailKey(verifiedEmail),
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return stale;
    const data = (await response.json()) as Row;
    if (!data.ok) return stale;
    const orderStatus = clean(data.status).toLowerCase();
    const paymentStatus = clean(data.paymentStatus).toLowerCase();
    const fulfillmentStatus = clean(data.fulfillmentStatus).toLowerCase();
    // Never replace a trusted cloud status with a missing upstream field.
    if (!orderStatus && !paymentStatus && !fulfillmentStatus) return stale;
    return {
      ...order,
      ...(orderStatus ? { orderStatus } : {}),
      ...(paymentStatus ? { paymentStatus } : {}),
      ...(fulfillmentStatus ? { fulfillmentStatus } : {}),
      shipment: data.shipment && typeof data.shipment === 'object' ? data.shipment : null,
      centerVisionSynced: true,
      verifiedAt: data.verifiedAt,
      shipments: data.shipments,
    };
  } catch {
    return stale;
  }
}

export async function lookupGuestOrder(
  orderNumber: string,
  email = '',
  turnstileToken = '',
  accessToken = '',
): Promise<Row> {
  const number = clean(orderNumber).toUpperCase();
  const normalizedEmail = emailKey(email);
  if (!number || (!normalizedEmail && !accessToken))
    return { state: 'invalid', order: null, source: 'none', error: null, accessToken: '' };

  let remoteError: unknown = null;
  try {
    const response = await fetch('/api/guest-order-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        orderNumber: number,
        email: normalizedEmail,
        turnstileToken,
        accessToken,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        String((data as Row)?.error || `guest_order_lookup_failed:${response.status}`),
      ) as Error & { status?: number };
      error.status = response.status;
      if (response.status === 400) {
        return {
          state: 'invalid',
          order: null,
          source: 'none',
          error,
          accessToken: '',
        };
      }
      remoteError = error;
    } else if (data?.order) {
      const returned = data.order as Row;
      if (clean(returned.orderNumber || returned.order_number).toUpperCase() !== number)
        return { state: 'not-found', order: null, source: 'none', error: null, accessToken: '' };
      return {
        state: 'success',
        order: await withCenterVisionStatus(
          normalizeOrder({
            ...returned,
            orderNumber: number,
            source: 'cloud',
            syncState: 'synced',
          }),
          clean(normalizedEmail || returned.email),
        ),
        source: 'cloud',
        error: null,
        accessToken: clean(data.accessToken),
        expiresAt: data.expiresAt || null,
      };
    }
  } catch (error) {
    remoteError = error;
  }

  if (remoteError) {
    return { state: 'error', order: null, source: 'none', error: remoteError, accessToken: '' };
  }
  return { state: 'not-found', order: null, source: 'none', error: null, accessToken: '' };
}

export async function getOrderDetails({
  orderNumber,
  userId,
  email = '',
  turnstileToken = '',
  accessToken = '',
}: {
  orderNumber?: string;
  userId?: string | null;
  email?: string;
  turnstileToken?: string;
  accessToken?: string;
}): Promise<Row> {
  const number = clean(orderNumber).toUpperCase();
  if (!number) return { state: 'not-found', order: null, error: null, accessToken: '' };
  if (userId) {
    const result = await getMyOrders(userId, { number });
    const order =
      result.orders.find((item) => clean(item.orderNumber).toUpperCase() === number) || null;
    const currentOrder = await withCenterVisionStatus(order, clean(order?.email || email));
    return {
      ...result,
      state: order ? result.state : 'not-found',
      order: currentOrder,
      accessToken: '',
    };
  }
  if (!email && !accessToken)
    return { state: 'verification-required', order: null, error: null, accessToken: '' };
  return lookupGuestOrder(number, email, turnstileToken, accessToken);
}
