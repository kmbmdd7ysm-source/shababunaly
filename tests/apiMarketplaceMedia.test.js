import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  useMarketplaceFixtures,
  provider,
  text,
  abortFixture,
  calls,
  invoke,
  check,
  cached,
} from './api-fixtures/marketplace.mjs';
import gallery from '../api/marketplace-gallery.ts';
import official from '../api/official-media.ts';

describe('Gallery and official media resolution', () => {
  useMarketplaceFixtures();

  const goat = 'https://www.goat.com/sneakers/fixture-6';
  const stock = 'https://stockx.com/fixture-6';
  const images = 'https://image.goat.com/';
  const stockImages = 'https://images.stockx.com/images/';
  const officialNike =
    'https://about.nike.com/en/newsroom/releases/winning-isnt-for-everyone-campaign';
  const video = 'https://video.example.invalid/';
  const mask = (response, status, error) => {
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(response.headers['content-type'], /application\/json/);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    const data = check(response, status, error);
    assert.ok(!JSON.stringify(data).includes('internal-error'));
    return data;
  };
  test('gallery accepts valid HEAD, rejects unsupported methods or sources before any fetch', async () => {
    mask(await invoke(gallery, { url: goat }, 'POST'), 405, 'method_not_allowed');
    for (const query of [
      undefined,
      { url: [] },
      { url: '' },
      { url: '/relative' },
      { url: 'bad input' },
    ]) {
      mask(await invoke(gallery, query), 400, 'invalid_url');
    }
    for (const url of [
      'https://other.invalid/product',
      'http://stockx.com/catalog',
      'https://image.goat.com/shoe.jpg',
      'https://goat.com.example.invalid/shoe',
    ]) {
      mask(await invoke(gallery, { url }, 'HEAD'), 400, 'unsupported_marketplace');
    }
    for (const url of [goat, 'https://goat.com/shoes', stock, 'https://www.stockx.com/shoes']) {
      const head = await invoke(gallery, { url: [url, 'invalid'] }, 'HEAD');
      check(head, 204);
      assert.match(head.headers['cache-control'], /s-maxage=86400/);
    }
    assert.equal(calls.length, 0);
  });
  test('GOAT galleries prioritize product and attachment angles, normalize widths and remove duplicate images', async () => {
    const html = [
      '<img src="' + images + 'brand-logo.png">',
      '<img src="' + stockImages + 'unrelated.jpg">',
      '<img src="' + images + 'product_template_pictures/front.jpg">',
      '<img src="' + images + 'product_template_pictures/front.jpg?width=1400">',
      '<img srcset="//image.goat.com/product_template_additional_pictures/side.jpg 1x, //image.goat.com/attachments/sole.jpg?width=1100 2x">',
      String.raw`<script>{"photo":"https:\u002f\u002fimage.goat.com\/attachments\/heel.jpg?quality=80\u0026width=600"}</script>`,
      '<meta content="https://unrelated.invalid/bad.jpg">',
      '<img src="http://image.goat.com/attachments/plain.jpg">',
      '<img src="/not-absolute.jpg">',
    ].join('\n');
    provider(() => html);
    const res = await invoke(gallery, { url: [' ' + goat + ' ', stock] });
    const out = cached(res);
    assert.equal(out.source, 'https://www.goat.com');
    assert.equal(out.count, 4);
    assert.deepEqual(
      new Set(out.images),
      new Set([
        images + 'product_template_pictures/front.jpg?width=1400',
        images + 'product_template_additional_pictures/side.jpg?width=1400',
        images + 'attachments/sole.jpg?width=1100',
        images + 'attachments/heel.jpg?quality=80&width=600',
      ]),
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.toString(), goat);
    assert.equal(calls[0].method, 'GET');
  });
  test('StockX gallery extracts only its own preferred media, including protocol-relative srcset and escaped entities', async () => {
    provider(
      () =>
        '<img src="' +
        images +
        'attachments/other.png"><img srcset="//cdn.stockx.com/side.jpg 1x, //images.stockx.com/hero.jpg?x=1&amp;y=2 2x"><meta content="https://images.stockx.com/hero.jpg?x=1&amp;y=2">',
    );
    const out = cached(await invoke(gallery, { url: stock }));
    assert.equal(out.count, 2);
    assert.equal(out.source, 'https://stockx.com');
    assert.deepEqual(
      new Set(out.images),
      new Set(['https://cdn.stockx.com/side.jpg', 'https://images.stockx.com/hero.jpg?x=1&y=2']),
    );
  });
  test('approved image URLs outside standard product paths are a fallback when preferred media is absent', async () => {
    provider(
      () =>
        '<img src="//image.goat.com/legacy/front.jpg"><img src="//image.goat.com/legacy/front.jpg">',
    );
    const out = cached(await invoke(gallery, { url: goat }));
    assert.deepEqual(out.images, [images + 'legacy/front.jpg?width=1400']);
  });
  test('a large gallery is deduplicated before truncation to thirty unique images', async () => {
    const urls = Array.from({ length: 40 }, (_, i) => stockImages + i + '.jpg');
    provider(() => urls.map((url) => '<img src="' + url + '"><img src="' + url + '">').join('\n'));
    const out = cached(await invoke(gallery, { url: stock }));
    assert.equal(out.count, 30);
    assert.deepEqual(out.images, urls.slice(0, 30));
  });
  test('unusable gallery metadata produces a noncacheable not-found response', async () => {
    for (const html of [
      '',
      '<html>empty</html>',
      '<img src="relative.jpg"><img src="https://unrelated.invalid/any.jpg">',
      '<img src="http://image.goat.com/a.png">',
    ]) {
      provider(() => html);
      mask(await invoke(gallery, { url: goat }), 404, 'gallery_not_found');
    }
  });
  test('gallery responds predictably when providers reject requests, return excessive lengths, or lose connectivity', async () => {
    provider(() => text('internal-error', 429));
    assert.equal(
      mask(await invoke(gallery, { url: stock }), 502, 'marketplace_fetch_failed').status,
      429,
    );
    provider(() => text('internal-error', 200, 5000001));
    mask(await invoke(gallery, { url: stock }), 502, 'marketplace_response_too_large');
    provider(() => new Error('internal-error'));
    mask(await invoke(gallery, { url: stock }), 502, 'marketplace_unavailable');
  });
  test('gallery aborts stalled reads at eight seconds and releases the timer', async (t) => {
    const { timers, delays } = abortFixture(t);
    mask(await invoke(gallery, { url: stock }), 502, 'marketplace_timeout');
    assert.deepEqual(delays, [8000]);
    assert.equal(timers.size, 0);
    assert.ok(calls[0].init.signal.aborted);
  });
  test('official video validates identifiers and methods including array and absent query values', async () => {
    mask(await invoke(official, { source: 'nike-winning' }, 'PUT'), 405, 'method_not_allowed');
    for (const query of [
      undefined,
      { source: [] },
      { source: '' },
      { source: 'unknown' },
      { source: 'https://media.invalid/a.mp4' },
    ]) {
      mask(await invoke(official, query), 400, 'invalid_source');
    }
    check(await invoke(official, { source: 'newbalance-basketball' }, 'HEAD'), 204);
    check(await invoke(official, { source: 'nike-kobe-hard-year' }, 'HEAD'), 204);
    assert.equal(calls.length, 0);
  });
  function verifyEmbed(out, id) {
    const u = new URL(out.embedUrl);
    assert.equal(u.origin, 'https://www.youtube-nocookie.com');
    assert.equal(u.pathname, '/embed/' + id);
    for (const key of ['autoplay', 'loop', 'mute', 'playsinline'])
      assert.equal(u.searchParams.get(key), '1');
    assert.equal(u.searchParams.get('controls'), '0');
    assert.equal(u.searchParams.get('playlist'), id);
  }
  test('the fixed official video catalog provides distinct HTTPS privacy embeds without fetching a third-party page', async () => {
    const keys = [
      'nike-kobe-hard-year',
      'nike-only-basketball',
      'nike-kobe-conductor',
      'jordan-too-easy',
      'under-armour-curry-make-that-old',
      'newbalance-quiet-noise',
      'adidas-basketball-is-everything',
      'adidas-ant-20-foot-hoop',
      'footlocker-hoops-lives-here',
      'footlocker-ant-adidas',
      'footlocker-melo-puma',
    ];
    const embeds = new Set();
    for (const key of keys) {
      const out = cached(await invoke(official, { source: [' ' + key + ' ', 'unknown'] }));
      assert.equal(out.source, key);
      assert.equal(new URL(out.sourceUrl).protocol, 'https:');
      assert.equal(out.videoUrl, '');
      const id = new URL(out.embedUrl).pathname.split('/').at(-1);
      assert.match(id, /^[a-zA-Z0-9_-]{11}$/);
      verifyEmbed(out, id);
      embeds.add(id);
    }
    assert.equal(embeds.size, keys.length);
    assert.equal(calls.length, 0);
  });
  const snippets = [
    ['embed', '<iframe src="https://www.youtube-nocookie.com/embed/Fixture1234?x=1"></iframe>'],
    ['watch', '<a href="https://www.youtube.com/watch?channel=test&amp;v=Fixture1234">Watch</a>'],
    ['shortlink', '<script>{"source":"https://youtu.be/Fixture1234"}</script>'],
    ['JSON id', '<script>{&quot;videoId&quot;:&quot;Fixture1234&quot;}</script>'],
  ];
  for (const [kind, html] of snippets)
    test('official video recovers a ' + kind + ' and emits a privacy embed', async () => {
      provider(() => html);
      const out = cached(await invoke(official, { source: 'nike-winning' }));
      assert.equal(out.videoUrl, '');
      assert.equal(out.sourceUrl, officialNike);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url.toString(), officialNike);
      verifyEmbed(out, 'Fixture1234');
    });
  test('official video prefers HTTPS MP4 over WebM and HLS, preserving URL parameters and an embed fallback', async () => {
    const html = [
      '<video src="//video.example.invalid/sample.webm"></video>',
      '<meta content="https://video.example.invalid/stream.m3u8">',
      String.raw`<script>{"desktopVideo":"https\u003a\u002f\u002fvideo.example.invalid\/sample.mp4?version=4\u0026lang=ar","videoId":"Fixture1234"}</script>`,
      '<video src="https://video.example.invalid/sample.mp4?version=4&amp;lang=ar"></video>',
    ].join('\n');
    provider(() => html);
    const out = cached(await invoke(official, { source: 'newbalance-basketball' }));
    assert.equal(out.sourceUrl, 'https://www.newbalance.com/basketball/');
    assert.equal(out.videoUrl, video + 'sample.mp4?version=4&lang=ar');
    verifyEmbed(out, 'Fixture1234');
  });
  test('official video accepts protocol-relative WebM and absolute HLS when MP4 is unavailable', async () => {
    for (const [html, url] of [
      [
        '<video src="//video.example.invalid/small.webm"></video><a>https://video.example.invalid/tv.m3u8</a>',
        video + 'small.webm',
      ],
      ['<script>{"mobileVideo":"//video.example.invalid/alt.webm"}</script>', video + 'alt.webm'],
      ['<p>https://video.example.invalid/playlist.m3u8?part=3</p>', video + 'playlist.m3u8?part=3'],
    ]) {
      provider(() => html);
      const out = cached(await invoke(official, { source: 'nike-winning' }));
      assert.equal(out.videoUrl, url);
      assert.equal(out.embedUrl, '');
    }
  });
  test('official media does not present malformed, unsupported or insecure video references as playable sources', async () => {
    for (const html of [
      '',
      '<video src="bad.mp4"></video>',
      '<video src="http://video.example.invalid/a.mp4">',
      '<video src="//video.example.invalid/a.mp4.bak">',
      '<iframe src="https://youtu.be/x"></iframe>',
    ]) {
      provider(() => html);
      mask(await invoke(official, { source: 'nike-winning' }), 404, 'official_video_not_found');
    }
  });
  test('official media masks HTTP failures, excess lengths and unavailable sources without caching them', async () => {
    for (const [raw, error] of [
      [text('internal-error', 403), 'official_source_fetch_failed'],
      [text('internal-error', 200, 8000001), 'official_source_too_large'],
      [new Error('internal-error'), 'official_source_unavailable'],
    ]) {
      provider(() => raw);
      mask(await invoke(official, { source: 'newbalance-basketball' }), 502, error);
    }
  });
  test('official media aborts stalled source reads after nine seconds', async (t) => {
    const { delays, timers } = abortFixture(t);
    mask(await invoke(official, { source: 'nike-winning' }), 502, 'official_source_timeout');
    assert.deepEqual(delays, [9000]);
    assert.equal(timers.size, 0);
  });
});
