import type { CatalogProduct } from '../context/CatalogContext';
import { getSubcategory } from '../data/categories.ts';

type Row = Record<string, unknown>;
const invalid = (): never => {
  throw new Error('invalid_publication');
};
const text = (value: unknown, max: number): string =>
  typeof value === 'string' && value.trim() && value.length <= max && !/[<>\p{Cc}]/u.test(value)
    ? value
    : invalid();
function bilingual(value: unknown, max: number) {
  const locale = value as Row;
  const en = text(locale?.en, max),
    ar = text(locale?.ar, max);
  if (!/[A-Za-z]/.test(en) || !/[\u0621-\u064a]/.test(ar)) invalid();
  return { en, ar };
}

// A publication provides only public merchandising fields. Never copy arbitrary
// specifications, costs, warehouse details or media URLs from an upstream row.
export function publication(row: Row) {
  const source = row.product as Row;
  const id = text(source?.id, 160);
  const slug = text(row.slug, 160);
  const sku = text(row.sku, 80);
  const image = text(source.image, 500);
  const category = text(source.category, 80);
  const subcategory = text(source.subcategory, 80);
  const color = text(row.color, 80);
  const colorName = bilingual(row.colorName, 80);
  const colorHex = text(row.colorHex, 7);
  if (
    (source.stage !== undefined && source.stage !== 'PUBLISHED') ||
    !Number.isSafeInteger(source.revision) ||
    Number(source.revision) <= 0 ||
    !/^cv-[\w.-]+$/.test(id) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    !/^[a-z0-9][a-z0-9_.-]{2,79}$/i.test(sku) ||
    !getSubcategory(category, subcategory) ||
    image.includes('..') ||
    !/^\/images\/products\/(?:[\w-]+\/)*[\w.-]+\.(?:webp|png|jpe?g|avif)$/i.test(image) ||
    colorName.en !== color ||
    !/^#[a-f0-9]{6}$/i.test(colorHex) ||
    row.sharedStock ||
    row.displayOnly ||
    typeof row.price !== 'number' ||
    !Number.isSafeInteger(Math.round(row.price * 100)) ||
    Math.round(row.price * 100) / 100 !== row.price
  )
    invalid();
  return {
    slug,
    sku,
    size: text(row.size, 80),
    color,
    colorName,
    colorHex,
    product: {
      id,
      revision: Number(source.revision),
      name: bilingual(source.name, 150),
      description: bilingual(source.description, 1200),
      brand: text(source.brand, 80),
      image,
      category,
      subcategory,
    },
  };
}

export function publishedProducts(base: CatalogProduct[], offers: Iterable<Row>): CatalogProduct[] {
  const byId = new Map<string, ReturnType<typeof createProduct>>();
  const slugs = new Set(base.map((item) => item.slug));
  const skus = new Set(base.flatMap((item) => (item.variants || []).map((v) => v.sku)));
  for (const row of offers) {
    if (row.product === undefined) continue;
    const entry = publication(row);
    const { product, sku, slug, size, color, colorHex, colorName } = entry;
    if (skus.has(sku)) invalid();
    skus.add(sku);
    let current = byId.get(product.id);
    if (!current) {
      if (slugs.has(slug) || base.some((item) => item.id === product.id)) invalid();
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
      invalid();
    const swatch = { key: color, name: colorName, hex: colorHex };
    const previous = current.colors.find((c) => c.key === color);
    if (previous && JSON.stringify(previous) !== JSON.stringify(swatch)) invalid();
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
