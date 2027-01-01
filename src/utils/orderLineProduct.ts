import { products } from '../data/products.ts';
import { basketballShoes } from '../data/basketballShoes.ts';
import { compressionProducts } from '../data/compressionProducts.ts';
import { psdProducts } from '../data/psdProducts.ts';
import type { CatalogProduct } from '../context/CatalogContext';

// Older receipts have no image. Match the complete static identity only, never
// an external URL from a saved basket, a neighbouring colour or a new offer.
const assortment = [
  ...products,
  ...compressionProducts,
  ...basketballShoes,
  ...psdProducts,
] as unknown as CatalogProduct[];
export function orderLineProduct(item: Record<string, unknown>) {
  if (!item.id || !item.sku) return;
  const product = assortment.find((p) => p.id === item.id && !p.legacyLha);
  const option = product?.variants?.find((v) => v.sku === item.sku);
  if (!product || !option) return;
  if (item.variant) {
    if (typeof item.variant !== 'object') return;
    const saved = item.variant as Record<string, unknown>;
    if (
      ['color', 'size'].some(
        (key) =>
          saved[key] != null &&
          String(saved[key]).toLowerCase() !== String(option[key]).toLowerCase(),
      )
    )
      return;
  }
  const swatch = product.colors?.find((c) => c.key === option.color);
  const image = swatch?.image || (product.colors?.length === 1 ? product.image : undefined);
  if (typeof image !== 'string' || !image.startsWith('/images/products/')) return;
  return { image, size: option.size, color: option.color };
}
