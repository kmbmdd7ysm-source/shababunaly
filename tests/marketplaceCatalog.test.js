import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scrapeGoatSeries,
  scrapeMarketplaceSeries,
  scrapeStockXCatalogAll,
} from '../api/_kobe-marketplace-catalog.ts';
import officialMedia from '../api/official-media.ts';

// Every provider is simulated. Track calls outside the handlers because an
// unavailable marketplace intentionally falls back to the remaining sources.
function providers(t, { hits = [], goat = '', stock = '' } = {}) {
  const unexpected = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    if (url.hostname.endsWith('.algolia.net') && init.method === 'POST') {
      return Response.json({ hits });
    }
    if (url.hostname === 'www.goat.com') return new Response(goat);
    if (url.hostname === 'stockx.com') {
      const page = url.searchParams.get('page');
      return new Response(!page || page === '1' ? stock : '');
    }
    unexpected.push(url.hostname);
    throw new Error('unknown provider');
  });
  t.after(() => assert.deepEqual(unexpected, []));
}

const photo = (color) => 'https://image.goat.com/attachments/' + color + '.jpg';
const hit = {
  name: 'Nike Kobe X Cloud',
  sku: 'CLOUD-101',
  slug: 'nike-kobe-x-cloud',
  grid_picture_url: photo('cloud'),
};

test('Roman X belongs exclusively to series 10, including the full StockX collection', async (t) => {
  const item = {
    title: 'Nike Kobe X Cloud',
    styleId: 'cloud101',
    urlKey: 'nike-kobe-x-cloud',
    imageUrl: 'https://images.stockx.com/images/cloud.jpg',
  };
  providers(t, { hits: [hit], stock: '<script>' + JSON.stringify(item) + '</script>' });
  for (let series = 4; series <= 12; series++) {
    const result = await scrapeMarketplaceSeries(series);
    if (series !== 10) {
      assert.deepEqual(result, { items: [], goatCount: 0, stockxCount: 0 });
      continue;
    }
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].kobeSeries, 'Kobe 10');
    assert.deepEqual(result.items[0].sourceMarketplaces, ['GOAT', 'StockX']);
  }
  const stock = await scrapeStockXCatalogAll();
  assert.deepEqual(
    stock.map((x) => x.kobeSeries),
    ['Kobe 10'],
  );
});

test('invalid search entries do not interrupt valid results or the HTML fallback', async (t) => {
  providers(t, {
    hits: [null, {}, { ...hit, name: 3 }, hit, null],
    goat:
      '<a href="/sneakers/kobe-10-lake"><img src="' +
      photo('lake') +
      '" alt="Nike Kobe 10 Lake"></a>SKU: LAKE-101',
  });
  const items = await scrapeGoatSeries(10);
  assert.deepEqual(
    items.map((item) => item.sourceSku),
    ['CLOUD-101', 'LAKE-101'],
  );
  assert.ok(items.every((item) => item.quoteOnly && !item.readyToShip));
});

const cards = [
  { name: 'Blue', sku: 'BLUE-1234', slug: 'kobe-6-blue' },
  { name: 'White', sku: 'WHITE-4567', slug: 'kobe-6-white' },
];
const markup = ({ name, slug, sku }) =>
  '<a href="/sneakers/' +
  slug +
  '"><img src="' +
  photo(slug) +
  '" alt="Nike Kobe 6 ' +
  name +
  '"></a><span>SKU: ' +
  sku +
  '</span>';
const embedded = ({ name, slug, sku }) => ({
  name: 'Nike Kobe 6 ' + name,
  url: '/sneakers/' + slug,
  sku,
  imageUrl: photo(slug),
});
for (const [format, goat] of [
  ['article', cards.map((card) => '<article>' + markup(card) + '</article>').join('')],
  ['list item', cards.map((card) => '<li>' + markup(card) + '</li>').join('')],
  ['sibling anchor', cards.map(markup).join('')],
  [
    'embedded JSON',
    '<script type="application/json">' + JSON.stringify(cards.map(embedded)) + '</script>',
  ],
]) {
  test(
    'adjacent ' + format + ' listings retain independent title, style, image and source link',
    async (t) => {
      providers(t, { goat });
      const rows = await scrapeGoatSeries(6);
      assert.equal(rows.length, 2);
      cards.forEach(({ name, slug, sku }, index) => {
        assert.equal(rows[index].name.en, 'Nike Kobe 6 ' + name);
        assert.equal(rows[index].sourceSku, sku);
        assert.equal(rows[index].image, photo(slug) + '?width=1200');
        assert.equal(rows[index].sourceUrl, 'https://www.goat.com/sneakers/' + slug);
      });
    },
  );
}
test('a listing with no photo never borrows its neighbor’s image', async (t) => {
  const incomplete =
    '<article><a href="/sneakers/kobe-6-incomplete">Nike Kobe 6 Incomplete</a></article>';
  providers(t, { goat: incomplete + '<article>' + markup(cards[1]) + '</article>' });
  const rows = await scrapeGoatSeries(6);
  assert.deepEqual(
    rows.map((row) => row.sourceSku),
    ['WHITE-4567'],
  );
});
test('official media accepts only configured source keys for GET and HEAD', async (t) => {
  const transport = t.mock.method(globalThis, 'fetch', async () => new Response(''));
  for (const method of ['GET', 'HEAD']) {
    for (const source of [
      'constructor',
      'toString',
      '__proto__',
      'missing',
      'nike-kobe-conductor',
    ]) {
      const res = {
        status(code) {
          this.code = code;
          return this;
        },
        setHeader() {},
        json(value) {
          this.body = value;
        },
        end() {
          this.ended = true;
        },
      };
      await officialMedia({ method, query: { source } }, res);
      if (source !== 'nike-kobe-conductor') {
        assert.equal(res.code, 400);
        assert.deepEqual(res.body, { ok: false, error: 'invalid_source' });
      } else if (method === 'HEAD') {
        assert.equal(res.code, 204);
        assert.equal(res.ended, true);
      } else {
        assert.equal(res.code, 200);
        assert.equal(new URL(res.body.embedUrl).hostname, 'www.youtube-nocookie.com');
      }
    }
  }
  assert.equal(transport.mock.callCount(), 0);
});
