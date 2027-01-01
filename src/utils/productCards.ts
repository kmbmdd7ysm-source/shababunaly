import { isVariantPurchasable, type ProductLike } from './productEligibility';
import type { CatalogProduct } from '../context/CatalogContext';

type CardIdentity = { id?: unknown; slug?: unknown; listingColor?: unknown };

export function cardKey(product: CardIdentity): string {
  return JSON.stringify([product.id, product.listingColor || '']);
}

export function cardUrl(product: CardIdentity): string {
  const color = product.listingColor;
  return (
    '/products/' +
    String(product.slug || '') +
    (color ? '?color=' + encodeURIComponent(String(color)) : '')
  );
}

// A storefront card is a view of a listing. Its original id remains the
// identity used for orders, favourites and stock. No catalogue data is edited.
function splitColors(p: CatalogProduct): CatalogProduct[] {
  const colors = p.colors || [];
  if (p.listingColor || colors.length < 2) return [p];
  const images = colors.map((c, i) => c.image || (i === 0 ? p.image : undefined));
  // Without a distinct photo, show the swatches on one card. Never present
  // an unrelated product photo as a colour that has no picture.
  if (
    !images.every((image) => typeof image === 'string' && image) ||
    new Set(images).size !== colors.length ||
    colors.some((c) => !c.key)
  )
    return [p];

  const rows = p.variants || [];
  const hasColorSkus = rows.some((row) => row.color);
  return colors.flatMap((color, i) => {
    const variants = rows.filter((row) => row.color === color.key && row.active !== false);
    if (hasColorSkus && !variants.length) return [];
    const orderable = variants.filter((v) => isVariantPurchasable(p as ProductLike, v));
    const prices = (orderable.length ? orderable : variants)
      .map((v) => Number(v.unitPrice))
      .filter((value) => Number.isFinite(value) && value > 0);
    const sizes = new Set(variants.map((v) => v.size).filter(Boolean));
    const stock = variants.reduce((sum, v) => sum + Math.max(0, Number(v.stock) || 0), 0);
    const gallery = Array.isArray(color.gallery) ? color.gallery : [];
    return [
      {
        ...p,
        listingColor: String(color.key),
        colors: [color],
        image: images[i],
        hoverImage: gallery.find((image) => image !== images[i]),
        gallery,
        variants,
        ...(sizes.size ? { sizes: (p.sizes || [...sizes]).filter((size) => sizes.has(size)) } : {}),
        ...(prices.length && p.price && !p.quoteOnly ? { price: Math.min(...prices) } : {}),
        ...(p.inventoryTracking && hasColorSkus
          ? {
              stock,
              available: p.available !== false && (stock > 0 || p.reservationAvailable === true),
              readyToShip:
                p.readyToShip === true &&
                variants.some((v) => v.readyToShip !== false && Number(v.stock) > 0),
            }
          : {}),
      },
    ];
  });
}

export function colorCards(products: CatalogProduct[]): CatalogProduct[] {
  return products.flatMap(splitColors);
}
