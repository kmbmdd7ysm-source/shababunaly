import { object } from './_store.js';

type Row = Record<string, unknown>;

function includesHolder(value: unknown, holder: unknown) {
  const normalized = (x: string) =>
    x
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{Cf}]+/gu, '');
  if (typeof value !== 'string' || typeof holder !== 'string') return false;
  const name = normalized(holder);
  return name.length > 0 && normalized(value).includes(name);
}

export function publicTransferText(row: Row, key: string) {
  const value = row[key];
  return typeof value === 'string' && !includesHolder(value, object(row.bank).beneficiary)
    ? value
    : undefined;
}

// Rebuild the destination even for older snapshots. Never forward configuration,
// staff metadata, the holder or a free-text field that repeats the holder.
function destination(value: unknown, currency: unknown, gift: boolean) {
  const raw = object(value);
  const fields = ['bank', 'account', 'instructions', 'reference'];
  if (
    (currency !== 'LYD' && currency !== 'USD') ||
    raw.currency !== currency ||
    (raw.beneficiary != null && typeof raw.beneficiary !== 'string') ||
    !fields.every((key) => typeof raw[key] === 'string' && raw[key].trim())
  )
    return;
  const safe: Row = { currency };
  if (
    typeof raw.identifier === 'string' &&
    !/^LY\d{23}$/i.test(String(raw.account).replace(/\s/g, ''))
  )
    fields.push('identifier');
  for (const key of fields) {
    if (includesHolder(raw[key], raw.beneficiary)) return;
    safe[key] = raw[key];
  }
  if (gift) {
    if (Number.isFinite(raw.hours)) safe.hours = raw.hours;
  } else {
    if (typeof raw.deadline !== 'string' || !Number.isFinite(Date.parse(raw.deadline))) return;
    safe.deadline = raw.deadline;
  }
  return safe;
}

export function publicOrderPayment(row: Row) {
  const result = { ...row };
  delete result.bank;
  delete result.beneficiary;
  const holder = object(row.bank).beneficiary;
  for (const key of ['bankReference', 'transfer_reference', 'bankDeadline', 'bankStatus']) {
    if (publicTransferText(row, key) === undefined) delete result[key];
  }
  if (row.payment_method === 'bank_transfer' && Array.isArray(row.order_items))
    result.order_items = row.order_items.map((entry) => {
      const line = { ...object(entry) };
      delete line.supplier;
      return line;
    });
  delete result.transfer_receipts;
  if (Array.isArray(row.transfer_receipts))
    result.transfer_receipts = row.transfer_receipts.map((entry) => {
      const receipt = object(entry);
      return Object.fromEntries(
        ['minor', 'createdAt', 'reviewedAt', 'status', 'note']
          .filter(
            (key) =>
              (typeof receipt[key] === 'string' || typeof receipt[key] === 'number') &&
              !includesHolder(receipt[key], holder),
          )
          .map((key) => [key, receipt[key]]),
      );
    });
  if (
    row.payment_method === 'bank_transfer' &&
    !row.shipping_quote_required &&
    row.bankPending !== true &&
    ![
      'AWAITING_BANK_INSTRUCTIONS',
      'PAYMENT_EXPIRED',
      'CANCELLED',
      'FULLY_PAID',
      'REFUNDED',
      'PARTIALLY_REFUNDED',
    ].includes(String(row.bankStatus)) &&
    !['cancelled', 'completed'].includes(String(row.order_status)) &&
    !['paid', 'refunded', 'partially_refunded', 'cancelled'].includes(String(row.payment_status))
  ) {
    const bank = destination(row.bank, row.display_currency, false);
    if (bank) {
      if (row.display_amount_due_now === 0 || Date.parse(String(bank.deadline)) > Date.now())
        result.bank = bank;
      else result.bankStatus = 'PAYMENT_EXPIRED';
    } else if (row.bank) {
      result.bankPending = true;
      result.bankStatus = 'AWAITING_BANK_INSTRUCTIONS';
    }
  }
  return result;
}

export function publicGiftPayment(row: Row, action: string) {
  const result = { ...row };
  delete result.bank;
  delete result.beneficiary;
  if (publicTransferText(row, 'rejection') === undefined) delete result.rejection;
  if (
    ['request', 'status'].includes(action) &&
    row.method === 'bank_transfer' &&
    row.state === 'AWAITING_FUNDING' &&
    !['AWAITING_BANK_INSTRUCTIONS', 'PAYMENT_EXPIRED'].includes(String(row.fundingState))
  ) {
    const bank = destination(row.bank, row.currency, true);
    const expires = row.expiresAt
      ? Date.parse(String(row.expiresAt))
      : Date.parse(String(row.createdAt)) + Number(bank?.hours) * 3600000;
    if (bank && expires > Date.now()) result.bank = bank;
    else if (expires <= Date.now()) result.fundingState = 'PAYMENT_EXPIRED';
  }
  return result;
}
