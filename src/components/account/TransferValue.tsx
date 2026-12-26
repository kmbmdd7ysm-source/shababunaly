import { useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';

export function isLibyanIban(value: string) {
  return /^LY\d{23}$/i.test(value.replace(/\s/g, ''));
}

// Clipboard access is opt-in per field. Keep the value selectable when the
// browser does not offer clipboard access, and never send it to share services.
export default function TransferValue({ value, label }: { value: string; label: string }) {
  const { lang } = useLanguage();
  const [feedback, setFeedback] = useState('');
  const copy = lang === 'ar' ? 'نسخ' : 'Copy';
  async function write() {
    try {
      await navigator.clipboard.writeText(isLibyanIban(value) ? value.replace(/\s/g, '') : value);
      setFeedback(lang === 'ar' ? 'تم النسخ' : 'Copied');
    } catch {
      setFeedback(lang === 'ar' ? 'انسخ يدوياً' : 'Copy manually');
    }
  }
  return (
    <>
      <bdi dir="ltr">{value}</bdi>
      {typeof navigator.clipboard?.writeText === 'function' && (
        <>
          {' '}
          <button
            type="button"
            className="link-btn"
            aria-label={copy + ' ' + label}
            onClick={() => void write()}
            onBlur={() => setFeedback('')}
          >
            <span aria-live="polite">{feedback || copy}</span>
          </button>
        </>
      )}
    </>
  );
}
