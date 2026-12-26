import type { CatalogProduct } from '../context/CatalogContext';
import { invalidPublication, publication } from '../../api/_catalog-publication.js';

type Row = Record<string, unknown>;

export function publishedProducts(base: CatalogProduct[], offers: Iterable<Row>): CatalogProduct[] {
  const byId = new Map<string, ReturnType<typeof createProduct>>();
  const slugs = new Set(base.map((item) => item.slug));
  const skus = new Set(base.flatMap((item) => (item.variants || []).map((v) => v.sku)));
  for (const row of offers) {
    if (row.product === undefined) continue;
    const entry = publication(row);
    const { product, sku, slug, size, color, colorHex, colorName } = entry;
    if (skus.has(sku)) invalidPublication();
    skus.add(sku);
    let current = byId.get(product.id);
    if (!current) {
      if (slugs.has(slug) || base.some((item) => item.id === product.id)) invalidPublication();
      slugs.add(slug);
      current = createProduct(entry, row.preorder === true);
      byId.set(product.id, current);
    }
    if (
      current.slug !== slug ||
      current.reservationAvailable !== row.preorder ||
      current.metadata !== JSON.stringify(product) ||
      current.variants.some((v) => v.color === color && v.size === size)
    )
      invalidPublication();
    const swatch = { key: color, name: colorName, hex: colorHex };
    const previous = current.colors.find((c) => c.key === color);
    if (previous && JSON.stringify(previous) !== JSON.stringify(swatch)) invalidPublication();
    if (!previous) current.colors.push(swatch);
    if (!current.sizes.includes(size)) current.sizes.push(size);
    current.variants.push({ sku, size, color });
    current.keywords.push(sku);
  }
  return [...byId.values()].map(({ metadata: _metadata, ...item }) => item);
}

function createProduct(entry: ReturnType<typeof publication>, preorder: boolean) {
  return {
    ...entry.product,
    metadata: JSON.stringify(entry.product),
    slug: entry.slug,
    sku: entry.sku,
    keywords: [] as string[],
    variants: [] as { sku: string; size: string; color: string }[],
    sizes: [] as string[],
    colors: [] as { key: string; name: { en: string; ar: string }; hex: string }[],
    inventorySource: 'center_vision',
    inventoryLocation: 'LY',
    status: 'active',
    mediaStatus: 'approved',
    retailAvailable: true,
    productType: entry.product.subcategory,
    reservationAvailable: preorder,
  };
}
