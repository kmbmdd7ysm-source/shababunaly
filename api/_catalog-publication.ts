// Intentionally dependency-free. The storefront and the emitted Node handler
// share this validator. A parity test checks these slugs against the shop rails.
export const publicationCategories: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'clothing',
    [
      'game-jerseys',
      'game-shorts',
      'game-sets',
      'practice-jerseys',
      'practice-shorts',
      't-shirts',
      'hoodies',
      'pants',
      'tracksuits',
      'compression',
      'boxer-briefs',
      'socks',
    ],
  ],
  ['footwear', ['in-court', 'off-court']],
  [
    'accessories',
    [
      'bags',
      'socks',
      'sleeves',
      'supports',
      'headwear',
      'towels',
      'bottles',
      'stickers-patches',
      'training-accessories',
    ],
  ],
  ['basketballs', ['indoor', 'outdoor', 'indoor-outdoor', 'custom-balls']],
  [
    'equipment',
    [
      'hoops-backboards',
      'rims-nets',
      'scoreboards-shot-clocks',
      'ball-carts',
      'court-equipment',
      'pumps-needles',
    ],
  ],
]);

// These grade-school editions were mapped to adult US sizes. Keep the
// masters and historical lines intact pending confirmed youth SKUs.
const youthSizeReview = new Set([
  'nike-kobe-10-gs-independence-day',
  'nike-kobe-11-gs-8-24',
  'nike-kobe-12-ad-gs-triple-black',
]);
export const pendingYouthSizes = (slug: unknown) =>
  typeof slug === 'string' && youthSizeReview.has(slug);

type Row = Record<string, unknown>;
export const invalidPublication = (): never => {
  throw new Error('invalid_publication');
};
const text = (value: unknown, max: number): string =>
  typeof value === 'string' && value.trim() && value.length <= max && !/[<>\p{Cc}]/u.test(value)
    ? value
    : invalidPublication();
function bilingual(value: unknown, max: number) {
  const locale = value as Row;
  const en = text(locale?.en, max),
    ar = text(locale?.ar, max);
  if (!/[A-Za-z]/.test(en) || !/[\u0621-\u064a]/.test(ar)) invalidPublication();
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
    !publicationCategories.get(category)?.includes(subcategory) ||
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
    invalidPublication();
  // Older feeds have no readback fields. New feeds must supply a coherent tuple.
  const identity = {
    productId: id,
    variantId: id + ':' + sku,
    productRevision: Number(source.revision),
  };
  const supplied = Object.keys(identity).some((key) => key in row);
  if (supplied && Object.entries(identity).some(([key, value]) => row[key] !== value))
    invalidPublication();
  return {
    ...(supplied ? identity : {}),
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
