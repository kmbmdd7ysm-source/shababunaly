import { Link, useLocation } from 'react-router-dom';
import { useEdition } from '../../context/SiteContent';
import { useLanguage } from '../../context/LanguageContext';
import '../../styles/edition.css';

export default function PublishedSections({ top = false }: { top?: boolean }) {
  const { pathname } = useLocation();
  const { lang } = useLanguage();
  const { blocks, revision } = useEdition();
  const matching = blocks.filter(
    (b) =>
      b.path === pathname &&
      !['seo', 'hero', 'product', 'feature'].includes(b.kind) &&
      ['announcement', 'navigation'].includes(b.kind) === top,
  );
  if (!matching.length) return null;
  return (
    <div className={top ? 'edition edition--nav' : 'edition'} data-revision={revision}>
      {matching.map((b, i) => {
        const title = lang === 'ar' ? b.titleAr : b.titleEn;
        const text = lang === 'ar' ? b.ar : b.en;
        const body = (
          <>
            {b.video ? (
              <video
                controls
                playsInline
                muted
                preload="none"
                aria-label={title || text}
                poster={b.poster}
                src={b.video}
              />
            ) : b.poster ? (
              <img loading="lazy" src={b.poster} alt="" />
            ) : null}
            {title && <strong>{title}</strong>}
            <span>{text}</span>
          </>
        );
        if (b.kind === 'faq' && title)
          return (
            <details key={i}>
              <summary>{title}</summary>
              <p>{text}</p>
            </details>
          );
        if (!b.link) return <div key={i}>{body}</div>;
        if (b.kind === 'social')
          return (
            <a key={i} href={b.link} rel="noreferrer" target="_blank">
              {body}
            </a>
          );
        return (
          <Link key={i} to={b.link}>
            {body}
          </Link>
        );
      })}
    </div>
  );
}
