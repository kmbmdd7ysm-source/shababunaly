import type { ReactElement } from 'react';
import Seo from '../components/common/Seo';
import ProductCard from '../components/shop/ProductCard';
import PublicPageHeader from '../components/content/PublicPageHeader';
import { useCatalog } from '../context/CatalogContext';
import { useLanguage } from '../context/LanguageContext';
import '../styles/catalog.css';

export default function LhaStorePage(): ReactElement {
  const { lhaStoreProducts } = useCatalog();
  const { pick } = useLanguage();
  const items = lhaStoreProducts() as Array<Record<string, unknown> & { id?: string }>;
  const collection = items.filter(
    (product) => product.comingSoon !== true && product.status !== 'coming_soon',
  );
  const comingSoon = items.filter(
    (product) => product.comingSoon === true || product.status === 'coming_soon',
  );

  return (
    <>
      <Seo
        title="LHA Official Store"
        description="Official Libya Hoops Academy products available through Shababuna."
        path="/lha-store"
      />

      <PublicPageHeader
        eyebrow={pick({
          en: 'Libya Hoops Academy · Shababuna',
          ar: 'أكاديمية ليبيا هوبس · شبابنا',
        })}
        title={pick({ en: 'LHA Official Store', ar: 'متجر LHA الرسمي' })}
        trail={[{ label: 'LHA' }]}
      >
        <img
          className="gw-partner-mark"
          src="/brand/lha-wordmark-black.svg"
          alt="Libya Hoops Academy"
          width="162"
          height="48"
        />
      </PublicPageHeader>

      <main className="lha-store-clean">
        <section className="lha-store-section" aria-labelledby="lha-available-title">
          <div className="lha-store-section__head">
            <h2 id="lha-available-title">{pick({ en: 'Collection', ar: 'المجموعة' })}</h2>
            <span>{collection.length}</span>
          </div>
          <div className="cc-product-grid">
            {collection.map((product, index) => (
              <ProductCard key={String(product.id)} product={product} eager={index < 4} />
            ))}
          </div>
        </section>

        {comingSoon.length ? (
          <section
            className="lha-store-section lha-store-section--soon"
            aria-labelledby="lha-soon-title"
          >
            <div className="lha-store-section__head">
              <h2 id="lha-soon-title">{pick({ en: 'Coming soon', ar: 'قريباً' })}</h2>
              <span>{comingSoon.length}</span>
            </div>
            <div className="cc-product-grid">
              {comingSoon.map((product) => (
                <ProductCard key={String(product.id)} product={product} />
              ))}
            </div>
          </section>
        ) : null}
      </main>
    </>
  );
}
