import { configured } from './_store.js';
import { malwareWorkerInternals } from './malware-scan-worker.js';
import { applyApiHeaders, guardPublicPost } from './_request-security.js';
import { validateEncodedFiles } from './_file-security.js';
import { verifyFormTurnstileToken } from './_turnstile.js';

import { resolveFormspreeEndpoint } from './_formspree-endpoint.js';
const ENDPOINT = resolveFormspreeEndpoint();
const clean = (value: unknown, max = 12000): string =>
  String(value ?? '')
    .replace(/\0/g, '')
    .slice(0, max);
const keyOf = (value: unknown): string =>
  String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, '_')
    .slice(0, 80);

type ApiReq = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};
type ApiRes = {
  setHeader: (n: string, v: string) => void;
  status: (c: number) => { json: (b: unknown) => unknown };
};
export default async function handler(req: ApiReq, res: ApiRes) {
  applyApiHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  if (
    !(await guardPublicPost(req, res, {
      maxBytes: 4_200_000,
      limit: 5,
      windowMs: 10 * 60_000,
      bucket: 'formspree-files',
      allowEphemeralFallback: true,
    }))
  )
    return;
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    if (
      !(await verifyFormTurnstileToken(
        body.turnstileToken,
        String(
          (Array.isArray(req.headers?.['x-forwarded-for'])
            ? req.headers?.['x-forwarded-for'][0]
            : req.headers?.['x-forwarded-for']) ||
            req.socket?.remoteAddress ||
            '',
        ),
      ))
    )
      return res.status(400).json({ ok: false, error: 'captcha_failed' });
    if (!/^https:\/\//i.test(ENDPOINT))
      return res.status(503).json({ ok: false, error: 'formspree_not_configured' });
    const files = validateEncodedFiles(body.files);
    // Center Vision stores originals privately. Its requests must not fall
    // back to a second copy in a third-party mailbox.
    if (files.length && configured())
      return res.status(409).json({ ok: false, error: 'use_private_upload' });
    for (const file of files) {
      const result = await malwareWorkerInternals
        .scanFile(
          { original_name: file.name, detected_mime: file.detectedMime, sha256: file.sha256 },
          file.buffer,
        )
        .catch(() => null);
      if (result?.verdict === 'infected')
        return res.status(400).json({ ok: false, error: 'invalid_attachment' });
      if (result?.verdict !== 'clean')
        return res.status(503).json({ ok: false, error: 'secure_file_scanning_unavailable' });
    }
    const form = new FormData();
    const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
    for (const [key, value] of Object.entries(payload).slice(0, 60)) {
      const safeKey = keyOf(key);
      if (safeKey)
        form.set(safeKey, clean(typeof value === 'object' ? JSON.stringify(value) : value));
    }
    files.forEach((file, index) =>
      form.append(
        index === 0 ? 'attachment' : `attachment_${index + 1}`,
        new Blob([file.buffer], { type: file.detectedMime }),
        file.name,
      ),
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const upstream = await fetch(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json' },
        body: form,
        signal: controller.signal,
        cache: 'no-store',
      });

      if (!upstream.ok)
        return res.status(502).json({
          ok: false,
          error: 'formspree_rejected',
          status: upstream.status,
        });
      return res.status(200).json({ ok: true, provider: 'formspree', filesReceived: files.length });
    } finally {
      clearTimeout(timeout);
    }
  } catch (error: unknown) {
    const code = clean(
      (error && typeof error === 'object' && 'message' in error
        ? (error as { message?: unknown }).message
        : error) || error,
      160,
    );
    const clientErrors = new Set([
      'too_many_files',
      'unsupported_file_type',
      'invalid_file_encoding',
      'invalid_file_size',
      'files_too_large',
      'executable_file_rejected',
      'file_signature_mismatch',
      'file_mime_mismatch',
      'product_image_must_be_image',
    ]);
    return res
      .status(clientErrors.has(code) ? 400 : 502)
      .json({ ok: false, error: clientErrors.has(code) ? code : 'formspree_delivery_failed' });
  }
}
