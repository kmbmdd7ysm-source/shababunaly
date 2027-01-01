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

function titleOf(p: CatalogProduct): string {
  return (typeof p.name === 'string' ? p.name : p.name?.en || p.name?.ar || '')
    .trim()
    .toLowerCase();
}

// A product link may represent just one colour or edition. Keep whole
// listings together, never combine SKUs, prices or stock across listings.
export function modelKey(p: CatalogProduct, separateDesigns = false): string {
  const title = titleOf(p);
  let model = String(p.modelId || p.model || '')
    .trim()
    .toLowerCase();
  if (p.kobeSeries) model = String(p.kobeSeries).toLowerCase();
  else if (p.subcategory === 'boxer-briefs' && p.brand === 'PSD' && !separateDesigns)
    model = 'psd-boxer-briefs';
  else if (p.category === 'basketballs') model = title.match(/\bbg\d{4}\b/)?.[0] || model;
  else if (p.subcategory === 'bags' || p.category === 'footwear')
    model ||= title.split(/\s+(?:[—–]|-|['‘“"])/)[0] || '';
  return [p.category, p.brand, model || title || p.slug || p.id].join(':').toLowerCase();
}

export function productKind(p: CatalogProduct): string {
  if (p.category !== 'clothing')
    return p.category === 'accessories' ? p.subcategory || 'accessories' : p.category || 'other';
  if (p.subcategory === 'boxer-briefs') return 'boxer-briefs';
  const name = titleOf(p);
  if (/long sleeve/.test(name)) return 'long-sleeves';
  if (/tights/.test(name)) return 'tights';
  if (/tank|sleeveless/.test(name)) return 'tanks';
  if (/shorts/.test(name)) return 'shorts';
  if (/compression shirt/.test(name)) return 'compression-shirts';
  if (/\b(?:tee|t-shirt)\b/.test(name)) return 'tees';
  if (/crewneck/.test(name)) return 'sweatshirts';
  return p.subcategory || p.productType || 'clothing';
}

function identities(p: CatalogProduct, separateDesigns: boolean): string[] {
  const keys = ['id:' + p.id, 'model:' + modelKey(p, separateDesigns)];
  if (p.slug) keys.push('slug:' + p.slug);
  if (p.sourceSku) keys.push('source:' + p.brand + ':' + String(p.sourceSku).toLowerCase());
  if (typeof p.image === 'string' && p.image)
    keys.push('cover:' + p.category + ':' + p.image.split(/[?#]/)[0]);
  return keys;
}

function modelCards(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[],
  separateDesigns: boolean,
): CatalogProduct[] {
  // Resolve aliases before picking a representative. A listing may match
  // one record by model and another by cover, regardless of feed order.
  const parents = new Map<string, string>();
  function root(key: string): string {
    const parent = parents.get(key);
    if (!parent) return key;
    const current = root(parent);
    parents.set(key, current);
    return current;
  }
  const shown = previous.flatMap((p) =>
    Array.isArray(p.styleOptions) ? (p.styleOptions as CatalogProduct[]) : [p],
  );
  for (const p of [...shown, ...products]) {
    const id = root('id:' + p.id);
    for (const key of identities(p, separateDesigns)) {
      const alias = root(key);
      if (alias !== id) parents.set(alias, id);
    }
  }
  const used = new Set(shown.map((p) => root('id:' + p.id)));
  const groups = new Map<string, CatalogProduct[]>();
  const ranked = products
    .map((p) => ({
      p,
      rank: isPreview(p) ? 2 : p.available === false ? 1 : 0,
      order: score(visit + ':' + p.id),
    }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order || a.p.id.localeCompare(b.p.id));
  const seen = new Set<string>();
  for (const { p } of ranked) {
    const key = root('id:' + p.id);
    if (used.has(key) || seen.has('id:' + p.id) || (p.slug && seen.has('slug:' + p.slug))) continue;
    seen.add('id:' + p.id);
    if (p.slug) seen.add('slug:' + p.slug);
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((options) => {
    const primary = options[0];
    if (!primary) return [];
    const choices = options.filter((item) => isPreview(item) === isPreview(primary));
    return choices.length > 1 ? [{ ...primary, styleOptions: choices }] : [primary];
  });
}

// Separate the physical cut from the department. A tank and a pair of
// tights can be different shapes but still belong to the same compression line.
function department(p: CatalogProduct): string {
  if (p.category !== 'clothing') return 'gear';
  return p.subcategory === 'compression' ? 'compression' : 'apparel';
}

function mix(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[],
): CatalogProduct[] {
  const groups = new Map<string, CatalogProduct[]>();
  const remaining = new Map<string, number>();
  for (const p of products) {
    const kind = productKind(p);
    remaining.set(kind, (remaining.get(kind) || 0) + 1);
    const key = department(p) + ':' + kind;
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  const totals = new Map([...groups].map(([key, rows]) => [key, rows.length]));
  const lastKind = new Map<string, number>();
  const lastCategory = new Map<string, number>();
  function remember(p: CatalogProduct, index: number) {
    lastKind.set(productKind(p), index);
    lastCategory.set(p.category || '', index);
  }
  previous.forEach((p, i) => remember(p, i - previous.length));
  const result: CatalogProduct[] = [];
  const shares = new Map<string, number>();
  const shown = new Map<string, number>();
  while (groups.size) {
    const i = result.length;
    // The opening row is a cross-section. Pace each remaining department
    // proportionally from here so a small one lasts through the final page.
    if (i === 4) {
      for (const queue of groups.values()) {
        const item = queue[0];
        if (!item) continue;
        const section = department(item);
        shares.set(section, (shares.get(section) || 0) + queue.length / (products.length - i));
      }
    }
    let best = -Infinity;
    let next = '';
    for (const [key, queue] of groups) {
      const item = queue[0];
      if (!item) continue;
      const kind = productKind(item);
      const section = department(item);
      const gap = i - (lastKind.get(kind) ?? -Infinity);
      const categoryGap = i - (lastCategory.get(item.category || '') ?? -Infinity);
      const total = totals.get(key) || queue.length;
      const due = ((i + 1) * total) / products.length - (total - queue.length);
      const sectionDue = (i - 3) * (shares.get(section) || 0) - (shown.get(section) || 0);
      // In small collections leave enough other cuts to separate the most common one.
      const count = remaining.get(kind) || 0;
      const urgent = i >= 4 && count > 1 && count * 2 >= products.length - i;
      const weight =
        (gap === 1 ? -1000 : 0) +
        (urgent ? 500 : 0) +
        (i < 4 ? Math.min(4, categoryGap) * 100 : sectionDue * 100) +
        Math.min(4, gap) * 8 +
        Math.min(4, categoryGap) * 3 +
        (!lastKind.has(kind) ? 6 : 0) +
        (i >= 4 ? Math.max(-3, Math.min(3, due)) * 2 : 0) +
        (score(visit + ':' + i + ':' + key) / 0x100000000) * 3;
      if (weight > best) {
        best = weight;
        next = key;
      }
    }
    const queue = groups.get(next);
    const product = queue?.shift();
    if (!queue?.length) groups.delete(next);
    if (!product) break;
    remember(product, i);
    const kind = productKind(product);
    remaining.set(kind, (remaining.get(kind) || 1) - 1);
    if (i >= 4) {
      const section = department(product);
      shown.set(section, (shown.get(section) || 0) + 1);
    }
    result.push(product);
  }
  return result;
}

export function rotateProducts(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[] = [],
): CatalogProduct[] {
  return mix(modelCards(products, visit, previous, false), visit, previous);
}

export function browseProducts(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[] = [],
  separateDesigns = false,
): CatalogProduct[] {
  const cards = modelCards(products, visit, previous, separateDesigns);
  const regular = mix(
    cards.filter((p) => !isPreview(p)),
    visit,
    previous,
  );
  const previews = mix(cards.filter(isPreview), visit, []);
  if (!previews.length) return regular;
  const count = Math.min(previews.length, Math.max(1, Math.floor(regular.length / 7)));
  const stride = Math.floor(regular.length / count);
  const start = Math.min(6, stride);
  const first = start + (score(visit + ':offset') % Math.min(4, stride - start + 1));
  const used = new Set<string>();
  let earliest = start;
  for (let i = 0; i < count; i++) {
    const target = first + i * (stride + 1);
    let index = target;
    let match = 0;
    let best = -Infinity;
    // Shift within the open space if a preview would sit beside the same cut.
    for (
      let slot = Math.max(earliest, target - 2);
      slot <= Math.min(regular.length, target + 2, target + stride - 6);
      slot++
    ) {
      const neighbors = regular.slice(Math.max(0, slot - 1), slot + 1).map(productKind);
      previews.forEach((p, j) => {
        const kind = productKind(p);
        const weight =
          (neighbors.includes(kind) ? -10 : 0) - (used.has(kind) ? 3 : 0) - Math.abs(slot - target);
        if (weight > best) {
          best = weight;
          index = slot;
          match = j;
        }
      });
    }
    const preview = previews.splice(match, 1)[0];
    if (preview) {
      used.add(productKind(preview));
      regular.splice(index, 0, preview);
      earliest = index + 7;
    }
  }
  return regular;
}
