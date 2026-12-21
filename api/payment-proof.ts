import { randomUUID } from 'node:crypto';
import { discardUnlinked, putPrivateObject, type Upload } from './_quarantine.js';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import {
  resolveSupabaseUser,
  supabaseAdminRequest,
  supabaseUserRequest,
} from './_supabase-admin.js';
import { validateEncodedFiles } from './_file-security.js';

type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};

type EncodedFile = {
  name: string;
  extension: string;
  detectedMime: string;
  byteSize: number;
  sha256: string;
  buffer: Buffer | Uint8Array;
};

const clean = (value: unknown, max = 1000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .trim()
    .slice(0, max);

export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 3_100_000,
      limit: 8,
      windowMs: 10 * 60_000,
      bucket: 'payment-proof',
    }))
  )
    return;
  let staged: Upload | undefined;
  try {
    const authorization = clean(req.headers?.authorization, 6000);
    const user = await resolveSupabaseUser(authorization);
    if (!user?.id) return res.status(401).json({ ok: false, error: 'authentication_required' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const entityType = clean(body.entityType, 20);
    const entityId = clean(body.entityId, 100);
    const amount = Number(body.amount);
    const currency = clean(body.currency || 'USD', 3).toUpperCase();
    if (
      !['order', 'quote', 'invoice'].includes(entityType) ||
      !entityId ||
      !Number.isFinite(amount) ||
      amount <= 0
    )
      return res.status(400).json({ ok: false, error: 'invalid_payment_proof_details' });
    const files = validateEncodedFiles(body.files) as EncodedFile[];
    const first = files[0];
    if (
      files.length !== 1 ||
      !first ||
      !['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(first.detectedMime)
    )
      return res.status(400).json({ ok: false, error: 'one_payment_proof_file_required' });
    const file = first;
    const assetId = randomUUID();
    const bucket = process.env.MEDIA_QUARANTINE_BUCKET || 'media-quarantine';
    const path = `payment-proofs/${user.id}/${assetId}.${file.extension}`;
    const upload = { id: assetId, bucket, path };
    await putPrivateObject(upload, file.buffer, file.detectedMime);
    staged = upload;
    const rows = (await supabaseAdminRequest('/rest/v1/media_assets?select=*', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        id: assetId,
        owner_user_id: user.id,
        entity_type: 'payment_proof',
        entity_id: entityId,
        bucket,
        storage_path: path,
        original_name: file.name,
        mime_type: file.detectedMime,
        byte_size: file.byteSize,
        sha256: file.sha256,
        scan_status: 'quarantined',
        visibility: 'private',
        metadata: { entityType },
      }),
    })) as Array<Record<string, unknown>>;
    const asset = Array.isArray(rows) ? rows[0] : null;
    if (
      !asset ||
      asset.id !== assetId ||
      asset.storage_path !== path ||
      asset.owner_user_id !== user.id ||
      asset.scan_status !== 'quarantined'
    )
      throw new Error('media_asset_create_failed');
    const proof = await supabaseUserRequest(
      '/rest/v1/rpc/customer_register_payment_proof',
      authorization,
      {
        method: 'POST',
        body: JSON.stringify({
          p_entity_type: entityType,
          p_entity_id: entityId,
          p_media_asset_id: asset.id,
          p_amount: amount,
          p_currency: currency,
          p_payment_method: clean(body.paymentMethod || 'bank_transfer', 80),
          p_reference: clean(body.reference, 240),
          p_note: clean(body.note, 2000),
        }),
      },
    );
    if (
      !proof ||
      typeof proof !== 'object' ||
      !('id' in proof) ||
      typeof proof.id !== 'string' ||
      !proof.id
    )
      throw new Error('proof_registration_unconfirmed');
    return res
      .status(201)
      .json({ ok: true, proof, asset: { id: asset.id, scanStatus: asset.scan_status } });
  } catch (error: unknown) {
    if (staged) await discardUnlinked(staged);
    const raw = clean(
      error && typeof error === 'object' && 'message' in error
        ? (error as { message?: unknown }).message
        : error,
      240,
    );
    const client = new Set([
      'too_many_files',
      'unsupported_file_type',
      'invalid_file_encoding',
      'invalid_file_size',
      'files_too_large',
      'executable_file_rejected',
      'file_signature_mismatch',
      'file_mime_mismatch',
      'product_image_must_be_image',
    ]).has(raw);
    const status = client
      ? 400
      : error && typeof error === 'object' && 'status' in error
        ? Number((error as { status?: unknown }).status || 503)
        : 503;
    return res
      .status(status)
      .json({ ok: false, error: client ? raw : 'payment_proof_unavailable' });
  }
}
