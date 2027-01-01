import { rotateProducts } from '../../utils/productRotation';
import { cardKey } from '../../utils/productCards';
import type { CatalogProduct } from '../../context/CatalogContext';
import ProductCard from '../shop/ProductCard';
import { useCatalog } from '../../context/CatalogContext';
import { recommend, type RecommendProduct } from '../../utils/recommendations.ts';
import { useRecentlyViewed } from '../../hooks/useRecentlyViewed';
import { useWishlist } from '../../hooks/useWishlist';
import { useCart } from '../../context/CartContext';
import { useLanguage } from '../../context/LanguageContext';

export default function Recommendations({ current }: { current?: RecommendProduct | null }) {
  const { products } = useCatalog();
  const { ids } = useRecentlyViewed(),
    w = useWishlist(),
    { items } = useCart(),
    { pick } = useLanguage();
  const catalog = products as RecommendProduct[];
  const candidates = recommend(catalog, {
    current: current || null,
    recent: ids,
    wishlist: w.ids || [],
    cart: (items as Array<{ id: string }>) || [],
  }).slice(0, 12);
  // Pick one photographed colour per recommendation without changing its relevance.
  const views = rotateProducts(candidates as CatalogProduct[], current?.id || 'recommended');
  const list = candidates
    .map((candidate) => views.find((p) => p.id === candidate.id))
    .filter((p): p is CatalogProduct => Boolean(p))
    .slice(0, 4);
  if (!list.length) return null;
  return (
    <section className="section section--muted recommendations-section">
      <div className="container">
        <p className="section-label">{pick({ en: 'PERSONALIZED', ar: 'مختارة لك' })}</p>
        <h2 className="section-title">{pick({ en: 'Recommended for you', ar: 'مقترحة لك' })}</h2>
        <div className="product-grid">
          {list.map((p) => (
            <ProductCard key={cardKey(p)} product={p} />
          ))}
        </div>
      </div>
    </section>
  );
}
