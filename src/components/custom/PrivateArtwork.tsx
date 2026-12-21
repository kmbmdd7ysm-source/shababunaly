import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import {
  artworkTypes,
  photoTypes,
  previewImage,
  validateSelection,
  type PhotoPreview,
} from '../../services/privateUploads';
import Icon from '../icons/Icon';
import '../../styles/private-artwork.css';

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let current = true;
    setUrl('');
    if (/\.(?:jpe?g|png|webp|heic|heif)$/i.test(file.name))
      void previewImage(file)
        .then((image) => {
          if (current) setUrl(image.url);
        })
        .catch(() => {
          /* Quarantine-only file on this device. */
        });
    return () => {
      current = false;
    };
  }, [file]);
  return url ? <img className="sh-private-thumb" src={url} alt="" width={48} height={48} /> : null;
}

export function usePrivateTransfer() {
  const { pick } = useLanguage();
  const [progress, setProgress] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  return {
    start() {
      const upload = new AbortController();
      controller.current = upload;
      setProgress(0);
      return { signal: upload.signal, report: setProgress };
    },
    finish() {
      controller.current = null;
      setProgress(null);
    },
    status:
      progress === null ? null : (
        <div className="sh-private-progress">
          <progress
            value={progress}
            max={100}
            aria-label={pick({ en: 'Upload progress', ar: 'تقدّم الرفع' })}
          />
          <span role="status">
            {progress === 100
              ? pick({ en: 'Verifying files…', ar: 'جارٍ التحقق من الملفات…' })
              : progress + '%'}
          </span>
          {progress < 100 && (
            <button type="button" onClick={() => controller.current?.abort()}>
              {pick({ en: 'Cancel upload', ar: 'إلغاء الرفع' })}
            </button>
          )}
        </div>
      ),
    failure(error: unknown) {
      if (!(error instanceof Error)) return '';
      switch (error.message) {
        case 'artwork_cancelled':
          return pick({
            en: 'Upload cancelled. Your files are still here. Submit again to retry.',
            ar: 'أُلغي الرفع. ملفاتك ما زالت هنا. أعد الإرسال للمحاولة مجدداً.',
          });
        case 'artwork_interrupted':
          return pick({
            en: 'Connection interrupted. Retry with the same details to check the request.',
            ar: 'انقطع الاتصال. أعد الإرسال بنفس البيانات للتحقق من الطلب.',
          });
        case 'files_too_large':
        case 'invalid_file_size':
          return pick({
            en: 'Files are too large. Choose smaller photos or fewer documents.',
            ar: 'حجم الملفات كبير. اختر صوراً أصغر أو مستندات أقل.',
          });
        case 'invalid_design_owner':
          return pick({
            en: 'Sign in to the account that saved this design and retry.',
            ar: 'سجّل الدخول بالحساب الذي حفظ هذا التصميم ثم أعد المحاولة.',
          });
        case 'invalid_artwork':
          return pick({
            en: 'Could not verify a file. Replace it with a JPG or PNG and retry.',
            ar: 'تعذر التحقق من أحد الملفات. استبدله بصورة JPG أو PNG وحاول مجدداً.',
          });
        default:
          return '';
      }
    },
  };
}

type Props = {
  files: File[];
  label: string;
  busy: boolean;
  onChange: (items: File[], preview: PhotoPreview | undefined) => void | Promise<void>;
  multiple?: boolean;
  onPreparing?: (busy: boolean) => void;
};
export default function PrivateArtwork({
  files,
  label,
  busy,
  onChange,
  multiple = false,
  onPreparing,
}: Props) {
  const { pick } = useLanguage();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const replace = useRef<number | null>(null);
  const disabled = reading || busy;
  async function add(raw: FileList | null, index: number | null) {
    if (disabled || !raw?.length) return;
    setReading(true);
    onPreparing?.(true);
    setError('');
    try {
      const incoming = Array.from(raw);
      if ((!multiple || index !== null) && incoming.length > 1) throw new Error('too_many_files');
      const next = multiple ? [...files] : [];
      if (index === null) next.push(...incoming);
      else next.splice(index, 1, ...incoming);
      validateSelection(next, multiple);
      let preview: PhotoPreview | undefined;
      for (const file of incoming) {
        if (!/\.(?:jpe?g|png|webp|heic|heif)$/i.test(file.name)) continue;
        try {
          preview = await previewImage(file);
        } catch {
          if (!multiple || !(/\.hei[cf]$/i.test(file.name) && file.size <= 2097152))
            throw new Error('invalid_artwork');
        }
      }
      await onChange(next, preview);
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      setError(
        code === 'too_many_files'
          ? pick({
              en: multiple ? 'Choose up to five files.' : 'Choose one photo.',
              ar: multiple ? 'اختر خمسة ملفات بحد أقصى.' : 'اختر صورة واحدة.',
            })
          : code === 'invalid_file_size' || code === 'files_too_large'
            ? pick({
                en: 'Choose smaller files. Photos up to 24 MB, documents up to 2 MB each.',
                ar: 'اختر ملفات أصغر. حتى 24 م.ب للصورة و2 م.ب لكل مستند.',
              })
            : pick({
                en: 'Cannot open this file. Try a JPG, PNG or WebP photo.',
                ar: 'تعذر فتح الملف. جرّب صورة JPG أو PNG أو WebP.',
              }),
      );
    } finally {
      setReading(false);
      onPreparing?.(false);
    }
  }
  function browse(index: number | null) {
    replace.current = index;
    picker.current?.click();
  }
  return (
    <div className="sh-private">
      <button
        type="button"
        className={'sh-private-drop' + (over ? ' is-over' : '')}
        disabled={disabled}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void add(e.dataTransfer.files, null);
        }}
        onClick={() => browse(null)}
      >
        <Icon name="upload" size={21} />
        <span>
          <strong>{label}</strong>
          <small>
            {reading
              ? pick({ en: 'Reading…', ar: 'جارٍ القراءة…' })
              : pick({ en: 'Browse or drop here', ar: 'اختر من جهازك أو اسحب الملف هنا' })}
          </small>
        </span>
      </button>
      <input
        type="file"
        ref={picker}
        hidden
        disabled={disabled}
        aria-label={label}
        multiple={multiple}
        accept={multiple ? artworkTypes : photoTypes}
        onChange={(event) => {
          void add(event.currentTarget.files, replace.current);
          event.currentTarget.value = '';
        }}
      />
      <label className="sh-private-camera">
        {pick({ en: 'Take a photo', ar: 'التقاط صورة' })}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          disabled={disabled}
          onChange={(event) => {
            void add(event.currentTarget.files, null);
            event.currentTarget.value = '';
          }}
        />
      </label>
      <small>
        {pick({
          en: 'JPG, PNG, WebP or supported HEIC · 24 MB per photo. Large photos are resized.',
          ar: 'JPG أو PNG أو WebP أو HEIC المدعوم · حتى 24 م.ب للصورة. يُصغّر حجم الصور الكبيرة.',
        })}
      </small>
      {multiple && (
        <small>
          {pick({
            en: 'Up to 5 files. PDF, CSV, XLSX and SVG up to 2 MB each, 2.9 MB combined after resizing. Documents stay private until verified.',
            ar: 'حتى 5 ملفات. PDF وCSV وXLSX وSVG حتى 2 م.ب لكل ملف و2.9 م.ب إجمالاً بعد التصغير. تبقى المستندات محجوزة لحين التحقق.',
          })}
        </small>
      )}
      {files.map((file, index) => (
        <div key={index} className="sh-private-item">
          <Thumbnail file={file} />
          <bdi>{file.name}</bdi>
          <div>
            <button type="button" disabled={disabled} onClick={() => browse(index)}>
              {pick({ en: 'Replace', ar: 'استبدال' })}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setError('');
                void onChange(
                  files.filter((_, i) => i !== index),
                  undefined,
                );
              }}
            >
              {pick({ en: 'Remove', ar: 'إزالة' })}
            </button>
          </div>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
