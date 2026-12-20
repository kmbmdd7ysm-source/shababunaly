import type { ReactElement } from 'react';
import Icon from '../icons/Icon';
import { useEffect, useRef, useState } from 'react';
import { lockDocumentScroll } from '../../utils/scrollLock';
import { useLanguage } from '../../context/LanguageContext';
export default function MediaLightbox({
  open,
  onClose,
  items = [],
  index = 0,
  onIndexChange,
  label,
}: {
  open?: boolean;
  onClose: () => void;
  items?: string[];
  index?: number;
  onIndexChange?: (index: number) => void;
  label?: string;
}): ReactElement | null {
  const { pick } = useLanguage();
  const dialog = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [i, setI] = useState(index);
  const touchStartX = useRef<number | null>(null);
  useEffect(() => setI(index), [index]);
  useEffect(() => {
    if (!open) return undefined;
    const old = document.activeElement;
    dialog.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && dialog.current) {
        const enabled = Array.from(
          dialog.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        ).filter((button) => button.getClientRects().length);
        const current = enabled.findIndex((button) => button === document.activeElement);
        if (current < 0 || (e.shiftKey ? current === 0 : current === enabled.length - 1)) {
          e.preventDefault();
          (e.shiftKey ? enabled.at(-1) : enabled[0])?.focus();
        }
      }
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') prev();
    };
    document.addEventListener('keydown', key);
    const unlock = lockDocumentScroll();
    return () => {
      document.removeEventListener('keydown', key);
      unlock();
      if (old instanceof HTMLElement) old.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [open, i]);
  if (!open) return null;
  const go = (n: number) => {
    const x = (n + items.length) % items.length;
    setI(x);
    onIndexChange?.(x);
    setZoom(1);
  };
  const next = () => go(i + 1),
    prev = () => go(i - 1);
  return (
    <div
      className="media-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={label || pick({ en: 'Media viewer', ar: 'عارض الوسائط' })}
      ref={dialog}
      tabIndex={-1}
    >
      <button
        className="lightbox-close"
        onClick={onClose}
        aria-label={pick({ en: 'Close', ar: 'إغلاق' })}
      >
        <Icon name="close" />
      </button>
      <button
        className="lightbox-nav prev"
        onClick={prev}
        aria-label={pick({ en: 'Previous', ar: 'السابق' })}
      >
        <Icon name="previous" />
      </button>
      <div
        className="lightbox-stage"
        role="presentation"
        onTouchStart={(e) => {
          if (zoom === 1) touchStartX.current = e.changedTouches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (zoom !== 1 || touchStartX.current == null) return;
          const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
          const delta = endX - touchStartX.current;
          touchStartX.current = null;
          if (Math.abs(delta) < 45) return;
          if (delta < 0) next();
          else prev();
        }}
        onDoubleClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') setZoom((z) => (z === 1 ? 2 : 1));
        }}
        onWheel={(e) => {
          e.preventDefault();
          setZoom((z) => Math.max(1, Math.min(3, z + (e.deltaY < 0 ? 0.25 : -0.25))));
        }}
      >
        <img
          src={items[i]}
          alt=""
          width="1600"
          height="2000"
          className={`lightbox-zoom-${Math.round(zoom * 100)}`}
          draggable="false"
          decoding="async"
        />
      </div>
      <button
        className="lightbox-nav next"
        onClick={next}
        aria-label={pick({ en: 'Next', ar: 'التالي' })}
      >
        <Icon name="next" />
      </button>
      <div className="lightbox-tools">
        <button
          onClick={() => setZoom((z) => Math.max(1, z - 0.25))}
          aria-label={pick({ en: 'Zoom out', ar: 'تصغير' })}
        >
          <Icon name="minus" />
        </button>
        <span>
          {i + 1} / {items.length}
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
          aria-label={pick({ en: 'Zoom in', ar: 'تكبير' })}
        >
          <Icon name="plus" />
        </button>
      </div>
    </div>
  );
}
