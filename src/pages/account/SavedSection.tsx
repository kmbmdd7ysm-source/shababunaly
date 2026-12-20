import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { listSavedDesigns } from '../../services/b2b';
import { manageProof } from '../../services/accountDesigns';
import type { ReactElement } from 'react';
import Icon from '../../components/icons/Icon';

type PickFn = (value: { en: string; ar: string }) => string;

export default function SavedSection({
  pick,
  wishlistCount,
  recentlyViewedCount,
  compareCount,
}: {
  pick: PickFn;
  wishlistCount: number;
  recentlyViewedCount: number;
  compareCount: number;
}): ReactElement {
  const userId = useAuth().user?.id;
  const [designs, setDesigns] = useState<Record<string, unknown>[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void listSavedDesigns(userId)
      .then((rows) => {
        if (active) setDesigns(rows);
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [userId]);
  const cards = [
    {
      key: 'wishlist',
      label: pick({ en: 'Wishlist', ar: 'المفضلة' }),
      value: wishlistCount,
      icon: 'heart',
    },
    {
      key: 'recent',
      label: pick({ en: 'Recently viewed', ar: 'شوهدت مؤخرًا' }),
      value: recentlyViewedCount,
      icon: 'eye',
    },
    {
      key: 'compare',
      label: pick({ en: 'Compared', ar: 'المقارنة' }),
      value: compareCount,
      icon: 'compare',
    },
  ];

  return (
    <section className="account-saved-section">
      <div className="account-section-heading">
        <div>
          <p className="section-label">{pick({ en: 'Saved', ar: 'المحفوظات' })}</p>
          <h2>{pick({ en: 'Saved activity', ar: 'النشاط المحفوظ' })}</h2>
          <p>
            {pick({
              en: 'Your saved products and recent shopping activity in one place.',
              ar: 'منتجاتك المحفوظة ونشاط التسوق الأخير في مكان واحد.',
            })}
          </p>
        </div>
      </div>
      <div className="account-saved-grid">
        {cards.map((card) => (
          <article className="account-saved-card" key={card.key}>
            <span className="account-saved-card__icon" aria-hidden="true">
              <Icon name={card.icon} size={19} strokeWidth={1.8} />
            </span>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
          </article>
        ))}
      </div>
      <h3>{pick({ en: 'Saved designs', ar: 'التصاميم المحفوظة' })}</h3>
      {unavailable && (
        <p role="alert">
          {pick({
            en: 'Could not load your designs. Try again later.',
            ar: 'تعذر تحميل تصاميمك. حاول مرة أخرى لاحقًا.',
          })}
        </p>
      )}
      {userId &&
        designs.map((item) => {
          const id = String(item.id);
          return (
            <article className="account-saved-card" key={id}>
              <Link to={'/customize/advanced?design=' + encodeURIComponent(id)}>
                {String(item.name)} · {pick({ en: 'Version', ar: 'الإصدار' })}{' '}
                {Number(item.version || 1)}
              </Link>
              {id.startsWith('native-') && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    if (
                      !window.confirm(
                        pick({
                          en: 'Delete this draft and revoke its link?',
                          ar: 'هل تريد حذف هذا التصميم وإلغاء رابط المشاركة؟',
                        }),
                      )
                    )
                      return;
                    void manageProof(userId, id, Number(item.version), 'remove')
                      .then(() => setDesigns((rows) => rows.filter((row) => row.id !== id)))
                      .catch(() => setUnavailable(true));
                  }}
                >
                  {pick({ en: 'Delete draft', ar: 'حذف المسودة' })}
                </button>
              )}
            </article>
          );
        })}
      <Link to="/customize/advanced">{pick({ en: 'Create a design', ar: 'أنشئ تصميمًا' })}</Link>
    </section>
  );
}
