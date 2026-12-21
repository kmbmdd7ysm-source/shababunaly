import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import type { UploadControl } from '../../services/privateUploads';
import { receiptPixels } from '../../services/receiptPixels';
type Props = {
  amount?: { currency: string; outstanding: number; suggested: number };
  disabled?: boolean;
  onUpload: (pixels: string, control: UploadControl, minor: number) => Promise<void>;
  onSuccess?: () => Promise<void>;
  successMessage?: string;
  onBusyChange?: (busy: boolean) => void;
  buttonClassName?: string;
};
export default function ReceiptUpload({
  amount,
  disabled = false,
  onUpload,
  onSuccess,
  onBusyChange,
  successMessage,
  buttonClassName = 'btn-primary',
}: Props) {
  const { lang } = useLanguage();
  const tr = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [photo, setPhoto] = useState<'none' | 'preparing' | 'ready'>('none');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const selection = useRef<AbortController | null>(null);
  const prepared = useRef<Promise<string | null> | null>(null);
  const active = useRef<AbortController | null>(null);
  const busy = progress !== null;
  const interrupted = tr(
    'Upload not confirmed. Check your photo and connection, then retry.',
    'لم يتأكد الرفع. راجع الصورة والاتصال وأعد المحاولة.',
  );
  useEffect(
    () => () => {
      selection.current?.abort();
      active.current?.abort();
    },
    [],
  );

  function choose(file?: File) {
    selection.current?.abort();
    setMessage('');
    setPhoto('none');
    prepared.current = null;
    preview.current?.setAttribute('width', '0');
    if (!file) return;
    const controller = new AbortController();
    selection.current = controller;
    setPhoto('preparing');
    prepared.current = receiptPixels(file, preview.current, controller.signal).then(
      (pixels) => {
        if (!controller.signal.aborted) setPhoto('ready');
        return pixels;
      },
      () => {
        if (!controller.signal.aborted) {
          setPhoto('none');
          setMessage(
            tr(
              'Upload not confirmed. Choose a readable photo up to 25 MB. If HEIC is unavailable, export it as JPEG or PNG.',
              'لم يتأكد الرفع. اختر صورة واضحة بحجم لا يتجاوز 25 ميغابايت. إذا تعذّر فتح HEIC، احفظ الصورة بصيغة JPEG أو PNG.',
            ),
          );
        }
        return null;
      },
    );
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || !prepared.current || active.current) return;
    const form = e.currentTarget;
    const value = String(new FormData(form).get('amount'));
    const minor = amount ? Math.round(Number(value) * 100) : 0;
    if (
      amount &&
      (!/^\d+(\.\d{1,2})?$/.test(value) ||
        !Number.isSafeInteger(minor) ||
        minor < 1 ||
        minor > amount.outstanding)
    ) {
      setMessage(tr('Check the amount transferred.', 'راجع قيمة الحوالة.'));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setProgress(0);
    onBusyChange?.(true);
    setMessage('');
    try {
      const pixels = await prepared.current;
      if (!pixels) return;
      controller.signal.throwIfAborted();
      await onUpload(pixels, { signal: controller.signal, report: setProgress }, minor);
      controller.signal.throwIfAborted();
      form.reset();
      choose();
      setMessage(
        successMessage ??
          tr(
            'Received for review. Your balance changes only after approval.',
            'استلمنا الإيصال للمراجعة. يتغيّر الرصيد بعد الاعتماد فقط.',
          ),
      );
      await onSuccess?.().catch(() =>
        setMessage(
          tr(
            'Receipt received for review. Refresh this order to check its status.',
            'استلمنا الإيصال للمراجعة. حدّث الطلب لمتابعة حالته.',
          ),
        ),
      );
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === 'receipt_conflict'
          ? tr(
              'Check the deadline, remaining balance and whether this receipt was already used.',
              'راجع المهلة والرصيد المتبقي وتأكد أن الإيصال لم يُستخدم مسبقاً.',
            )
          : controller.signal.aborted
            ? tr(
                'Upload stopped. Check the order before retrying.',
                'توقف الرفع. راجع الطلب قبل إعادة المحاولة.',
              )
            : interrupted,
      );
    } finally {
      setProgress(null);
      onBusyChange?.(false);
      active.current = null;
    }
  }

  const previewTitle = tr('Preview receipt', 'معاينة الإيصال');
  return (
    <>
      <form onSubmit={(event) => void submit(event)}>
        {amount && (
          <label>
            {tr('Amount transferred', 'قيمة الحوالة')} · {amount.currency}
            <input
              key={amount.suggested}
              name="amount"
              type="number"
              min="0.01"
              step="0.01"
              max={(amount.outstanding / 100).toFixed(2)}
              inputMode="decimal"
              required
              defaultValue={(amount.suggested / 100).toFixed(2)}
              disabled={disabled || busy}
            />
          </label>
        )}
        <label>
          {tr(
            'Receipt photo · JPEG, PNG, WebP or supported HEIC · up to 25 MB',
            'صورة الإيصال · JPEG أو PNG أو WebP أو HEIC المدعوم · حتى 25 ميغابايت',
          )}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
            required
            disabled={disabled || busy}
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </label>
        <details hidden={photo !== 'ready'}>
          <summary>{previewTitle}</summary>
          <canvas ref={preview} role="img" aria-label={previewTitle} />
        </details>
        {busy && (
          <progress aria-label={tr('Upload progress', 'تقدّم الرفع')} max={100} value={progress} />
        )}
        <button
          className={buttonClassName}
          type="submit"
          disabled={disabled || busy || photo === 'none'}
        >
          {busy
            ? tr('Uploading…', 'جارٍ الرفع…')
            : tr('Submit receipt for review', 'إرسال الإيصال للمراجعة')}
        </button>
        {busy && (
          <button type="button" className="btn-secondary" onClick={() => active.current?.abort()}>
            {tr('Cancel', 'إلغاء')}
          </button>
        )}
      </form>
      <p role="status">{message}</p>
    </>
  );
}

export function useExpired(deadline: number) {
  const [, update] = useState(0);
  const expired = Date.now() >= deadline;
  useEffect(() => {
    if (expired || !Number.isFinite(deadline)) return;
    // Deadline can exceed the browser's maximum timeout. Reschedule long waits.
    let timer: number;
    function check() {
      const remaining = deadline - Date.now();
      if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 2147483647));
      else update((n) => n + 1);
    }
    check();
    return () => window.clearTimeout(timer);
  }, [deadline, expired]);
  return expired;
}
