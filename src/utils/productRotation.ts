import type { CatalogProduct } from '../context/CatalogContext';

// A reload starts a new rotation. The history entry keeps its order on Back,
// even if inventory arrives in a different order or the customer changes language.
export const rotationId = Math.floor(Math.random() * 0x100000000);

function score(key: string): number {
  let hash = rotationId;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  // Mix the final digits as well (many product IDs differ only in their suffix).
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export function isPreview(product: CatalogProduct): boolean {
  return product.comingSoon === true || product.status === 'coming_soon';
}

export function rotateProducts(products: CatalogProduct[], visit: string): CatalogProduct[] {
  return products
    .map((product) => ({ product, order: score(visit + ':' + product.id) }))
    .sort((a, b) => a.order - b.order || a.product.id.localeCompare(b.product.id))
    .map(({ product }) => product);
}

// Only sample previews for discovery. Never drop ordinary products or append
// the unused previews as a solid block at the end of the grid.
export function browseProducts(products: CatalogProduct[], visit: string): CatalogProduct[] {
  const regular: CatalogProduct[] = [];
  const previews: CatalogProduct[] = [];
  for (const product of rotateProducts(products, visit)) {
    (isPreview(product) ? previews : regular).push(product);
  }
  if (!previews.length) return regular;
  const count = Math.min(previews.length, Math.max(1, Math.floor(regular.length / 7)));
  const stride = Math.floor(regular.length / count);
  const start = Math.min(6, stride);
  const first = start + (score(visit + ':offset') % Math.min(4, stride - start + 1));
  for (let i = count - 1; i >= 0; i--) {
    const preview = previews[i];
    if (preview) regular.splice(first + i * stride, 0, preview);
  }
  return regular;
}
