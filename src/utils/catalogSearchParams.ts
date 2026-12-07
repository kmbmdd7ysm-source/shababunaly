const MAX_QUERY_LENGTH = 160;
const MAX_SELECTION_LENGTH = 80;
const MAX_SELECTIONS = 16;

function clean(value: string | null, limit: number): string {
  return (value || '')
    .normalize('NFC')
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, limit);
}

function boundedSelections(params: URLSearchParams, key: string) {
  const selected = new Set<string>();
  for (const [param, value] of params) {
    if (param !== key) continue;
    const entry = clean(value, MAX_SELECTION_LENGTH);
    if (entry) selected.add(entry);
    if (selected.size === MAX_SELECTIONS) break;
  }
  return [...selected];
}

function validPrice(value: string | null) {
  if (!value || value.length > 24) return '';
  const amount = value.trim();
  return /^\d+(?:\.\d{1,2})?$/.test(amount) && Number.isFinite(Number(amount)) ? amount : '';
}

export function readCatalogSearchParams(params: URLSearchParams, sorts: readonly string[]) {
  const sort = params.get('sort');
  const priceMin = validPrice(params.get('min'));
  const priceMax = validPrice(params.get('max'));
  const reversed = priceMin && priceMax && Number(priceMin) > Number(priceMax);
  return {
    sizes: boundedSelections(params, 'size'),
    colors: boundedSelections(params, 'color'),
    brands: boundedSelections(params, 'brand'),
    productTypes: boundedSelections(params, 'type'),
    priceMin: reversed ? '' : priceMin,
    priceMax: reversed ? '' : priceMax,
    q: clean(params.get('q'), MAX_QUERY_LENGTH),
    sort: sort && sorts.includes(sort) ? sort : 'featured',
  };
}
