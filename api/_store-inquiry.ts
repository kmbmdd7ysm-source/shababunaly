import { createHash } from 'node:crypto';
import { store, configured } from './_store.js';

export function requiresInbox() {
  return configured() || process.env.NODE_ENV === 'production';
}

const detailsFields = [
  'reference',
  'country',
  'productUrl',
  'preferredBrand',
  'desiredQuantity',
  'size',
  'color',
  'targetBudget',
  'requiredDate',
  'preferredContactMethod',
  'whatsapp',
  'consent',
  'artworkReference',
  'attachments',
  'fabric',
  'placement',
  'roster',
  'designId',
  'currency',
  'subject',
  'product',
  'notes',
  'quantity',
  'sizes',
  'teamName',
  'design',
  'amount',
  'recipientEmail',
  'recipientName',
  'deliveryDate',
];
export async function saveInquiry(data: Record<string, unknown>) {
  const text = (value: unknown) => String(value ?? '').trim();
  const details = Object.fromEntries(
    detailsFields.filter((name) => text(data[name])).map((name) => [name, text(data[name])]),
  );
  const row = {
    fullName: text(data.customer_name || data.customerName || data.name) || 'Website visitor',
    email: text(data.customer_email || data.customerEmail || data.email).toLowerCase() || undefined,
    phone: text(data.phone || data.whatsapp) || undefined,
    organizationName: text(data.organization || data.company || data.teamName) || undefined,
    inquiryType: text(data.request_type || data.formType || data.requestType) || 'website',
    message:
      text(data.message || data.description || data.details || data.subject) || 'Website inquiry',
    locale: text(data.language || data.locale).startsWith('ar') ? 'ar' : 'en',
    details,
  };
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        row.inquiryType,
        row.email,
        row.phone,
        data.idempotencyKey || data.reference_id || data.referenceId || row,
      ]),
    )
    .digest('hex');
  const saved = await store('inquiry', { ...row, key });
  if (saved.publicId !== 'SH-INQ-' + key || typeof saved.createdAt !== 'string')
    throw new Error('inquiry_unavailable');
  return {
    id: saved.publicId,
    requestNumber: saved.publicId,
    status: 'received',
    createdAt: saved.createdAt,
    persisted: true,
  };
}
