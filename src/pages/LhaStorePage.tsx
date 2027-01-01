import type { ReactElement } from 'react';
import Seo from '../components/common/Seo';
import ProductCard from '../components/shop/ProductCard';
import { cardKey } from '../utils/productCards';
import PublicPageHeader from '../components/content/PublicPageHeader';
import { useCatalog } from '../context/CatalogContext';
import { useLanguage } from '../context/LanguageContext';
import { useShopWindow } from '../hooks/useShopWindow';
import { browseProducts } from '../utils/productRotation';
import '../styles/catalog.css';

export default function LhaStorePage(): ReactElement {
  const { lhaStoreProducts } = useCatalog();
  const { pick } = useLanguage();
  const { visit, visibleCards, loadMore } = useShopWindow();
  const collection = browseProducts(lhaStoreProducts(), visit);
  const visible = visibleCards(collection);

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
          <div className="cc-product-grid" id="lha-products">
            {visible.map((product, index) => (
              <ProductCard key={cardKey(product)} product={product} eager={index < 4} />
            ))}
          </div>
          {visible.length < collection.length && (
            <button
              type="button"
              className="shop-load-more"
              aria-controls="lha-products"
              onClick={loadMore}
            >
              {pick({ en: 'Load More', ar: 'عرض المزيد' })}
            </button>
          )}
        </section>
      </main>
    </>
  );
}
