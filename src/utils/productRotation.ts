import type { CatalogProduct } from '../context/CatalogContext';
import { colorCards, cardKey } from './productCards';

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

// Use the model for spacing, never as a substitute for colour identity.
export function modelKey(p: CatalogProduct): string {
  const title = titleOf(p);
  let model = String(p.modelId || p.model || '')
    .trim()
    .toLowerCase();
  if (p.kobeSeries) model = String(p.kobeSeries).toLowerCase();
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

// Distinct colourways may have their own URL or a shared slug with a
// colour parameter. Never hide a colour because another one shares a series.
function uniqueCards(products: CatalogProduct[], previous: CatalogProduct[]): CatalogProduct[] {
  const seen = new Set<string>();
  function include(p: CatalogProduct) {
    const keys = ['id:' + cardKey(p)];
    if (p.slug) keys.push('link:' + p.slug + ':' + String(p.listingColor || ''));
    if (typeof p.image === 'string' && p.image)
      keys.push('photo:' + p.category + ':' + p.image.split(/[?#]/)[0]);
    if (keys.some((key) => seen.has(key))) return false;
    for (const key of keys) seen.add(key);
    return true;
  }
  previous.forEach(include);
  return colorCards(products).filter(include);
}

// The shoe feed labels every colour as "listed-colorway". Use the edition
// names for those photos, then fall back to the ordinary swatch data.
function palette(p: CatalogProduct): string {
  const name = p.category === 'footwear' ? p.slug || '' : String(p.colors?.[0]?.key || '');
  if (/reverse-grinch|total-orange|gym-red|rivalry|philippines|^red|university-red/.test(name))
    return 'warm';
  if (/grinch|emerald|girl-dad|venice-beach|green|teal/.test(name)) return 'green';
  if (/x-ray|dodgers|philly|what-the-kobe|christmas|blue|royal/.test(name)) return 'blue';
  if (/think-pink|warning-label|purple|pink/.test(name)) return 'pink';
  if (/halo|sail|platinum|^white|cream|ivory/.test(name)) return 'light';
  if (/black|mamba-day|masterpiece|gift-of-mamba|galaxy|navy/.test(name)) return 'dark';
  return 'neutral';
}

function presentation(p: CatalogProduct, visit: string) {
  const tone = palette(p);
  const accent = ['warm', 'green', 'blue', 'pink'].includes(tone);
  return { product: p, model: modelKey(p), tone, accent, order: score(visit + ':' + cardKey(p)) };
}

type Look = ReturnType<typeof presentation>;

// Alternate eye-catching editions with lighter and darker neighbours. Keep
// siblings apart even on a department page made entirely of one kind of item.
function takeLook(queue: Look[], recent: Look[], index: number): CatalogProduct {
  const opening = ['accent', 'dark', 'light', 'accent', 'neutral', 'accent', 'dark', 'light'];
  const target = opening[index % opening.length];
  // Reserve enough other models to separate editions in the last rows too.
  const left = new Map<string, number>();
  for (const look of queue) left.set(look.model, (left.get(look.model) || 0) + 1);
  let best = -Infinity;
  let selected = 0;
  for (const [j, look] of queue.entries()) {
    const sibling = recent.findIndex((other) => look.model === other.model);
    const count = left.get(look.model) || 1;
    const mustSpace = count > 1 && count * 2 >= queue.length;
    const weight =
      (sibling === 0 ? -400 : mustSpace ? 180 : sibling === -1 ? 0 : -100 + sibling * 5) +
      (look.product.available === false && !isPreview(look.product) ? -50 : 0) +
      (look.tone === recent[0]?.tone ? -12 : 0) +
      (look.tone === target || (target === 'accent' && look.accent) ? 8 : 0) +
      (look.accent && recent[1]?.tone === look.tone ? -3 : 0) +
      look.order / 0x100000000;
    if (weight > best) {
      best = weight;
      selected = j;
    }
  }
  const chosen = queue.splice(selected, 1)[0];
  if (!chosen) throw new Error('Empty product group');
  recent.unshift(chosen);
  if (recent.length > 8) recent.pop();
  return chosen.product;
}

function openingPriority(kind: string, position: number): number {
  const preferred = ['footwear', 'tees', 'bags', 'basketballs'];
  if (kind === preferred[position]) return 80;
  if (['game-jerseys', 'tees', 'shorts', 'tanks', 'bags', 'basketballs'].includes(kind)) return 30;
  return 0;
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
  const groups = new Map<string, Look[]>();
  const remaining = new Map<string, number>();
  for (const p of products) {
    const kind = productKind(p);
    remaining.set(kind, (remaining.get(kind) || 0) + 1);
    const key = department(p) + ':' + kind;
    const group = groups.get(key) ?? [];
    group.push(presentation(p, visit));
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
  const recent = previous
    .slice(-8)
    .reverse()
    .map((p) => presentation(p, visit));
  const result: CatalogProduct[] = [];
  const shares = new Map<string, number>();
  const shown = new Map<string, number>();
  while (groups.size) {
    const i = result.length;
    // The opening row is a cross-section. Pace each remaining department
    // proportionally from here so a small one lasts through the final page.
    if (i === 4) {
      for (const queue of groups.values()) {
        const item = queue[0]?.product;
        if (!item) continue;
        const section = department(item);
        shares.set(section, (shares.get(section) || 0) + queue.length / (products.length - i));
      }
    }
    let best = -Infinity;
    let next = '';
    for (const [key, queue] of groups) {
      const item = queue[0]?.product;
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
      // A different tee is preferable to stacking two colours of the same
      // long-sleeve top in one row, even if that repeats a cut.
      const repeatsModel =
        groups.size > 1 &&
        queue.every((row) =>
          recent.some((other, distance) => distance < 4 && other.model === row.model),
        );
      const weight =
        (gap === 1 ? -1000 : 0) +
        (repeatsModel ? -1600 : 0) +
        (urgent ? 500 : 0) +
        (i < 4 ? Math.min(4, categoryGap) * 150 + openingPriority(kind, i) : sectionDue * 100) +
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
    const product = queue?.length ? takeLook(queue, recent, i) : undefined;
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

// Keep the opening edit varied even when one collection has more prints
// than the rest of the shop combined. Spread the remaining designs over all
// later batches so every colour is reachable without a separate menu.
function merchandise(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[],
): CatalogProduct[] {
  const prints = products.filter((p) => p.subcategory === 'boxer-briefs');
  if (!prints.length || prints.length === products.length) return mix(products, visit, previous);
  const main = mix(
    products.filter((p) => p.subcategory !== 'boxer-briefs'),
    visit,
    previous,
  );
  const designs = mix(prints, visit, previous);
  const front = Math.min(36, Math.floor(main.length / 3));
  const lead = Math.min(designs.length, Math.floor(front / 12));
  const rest = designs.length - lead;
  const cards: CatalogProduct[] = [];
  let a = 0,
    b = 0;
  for (let i = 0; i < products.length; i++) {
    const desired =
      i < front
        ? Math.min(lead, Math.floor((i + 3) / 12))
        : lead + Math.round(((i - front + 1) * rest) / (products.length - front));
    const chosen = b < desired ? designs[b++] : main[a++];
    if (chosen) cards.push(chosen);
  }
  return cards;
}

export function rotateProducts(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[] = [],
): CatalogProduct[] {
  return merchandise(uniqueCards(products, previous), visit, previous);
}

export function browseProducts(
  products: CatalogProduct[],
  visit: string,
  previous: CatalogProduct[] = [],
): CatalogProduct[] {
  const cards = uniqueCards(products, previous);
  const regular = merchandise(
    cards.filter((p) => !isPreview(p)),
    visit,
    previous,
  );
  const previews = mix(cards.filter(isPreview), visit, []);
  if (!previews.length) return regular;
  const count = Math.min(previews.length, Math.max(1, Math.floor(regular.length / 6)));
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
