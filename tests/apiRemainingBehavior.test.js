import test from 'node:test';
import assert from 'node:assert/strict';
import gallery from '../api/marketplace-gallery.ts';
import catalog from '../api/kobe-marketplace-catalog.ts';
import logo from '../api/custom-design-asset.ts';
import quote from '../api/public-quote-request.ts';
import { mediaWorkerInternals } from '../api/media-scan-worker.ts';
import payment from '../api/payment-webhook.ts';
import { invoke, isolate, isolatedDb, orderNumber, requestId } from './isolated-api.mjs';
import { file, hmac, hookSecret } from './api-fixtures/provider.mjs';

test('a gallery tolerates missing image sizes and skips empty responsive candidates', async (t) => {
  const page = 'https://www.goat.com/sneakers/fixture-shoe';
  const html =
    '<img srcset="//image.goat.com/attachments/front.jpg 1x, , //image.goat.com/attachments/side.jpg 2x, ">';
  const calls = isolate(t, {}, ({ url }) => (url.href === page ? new Response(html) : undefined));
  const response = await invoke(gallery, { method: 'GET', query: { url: page } });
  assert.equal(response.code, 200);
  assert.deepEqual(response.data.images, [
    'https://image.goat.com/attachments/front.jpg?width=1400',
    'https://image.goat.com/attachments/side.jpg?width=1400',
  ]);
  assert.equal(response.data.count, 2);
  assert.equal(calls.length, 1);
});

test('catalog handles a leading product URL and repeated search hits with a trailing slash and no SKU', async (t) => {
  const hit = {
    name: 'Nike Kobe 6 Arctic',
    slug: 'nike-kobe-6-arctic/',
    main_picture_url: 'https://image.goat.com/attachments/arctic.jpg',
  };
  const listing =
    'https://www.goat.com/sneakers/kobe-6-sunset\n<img alt="Kobe 6 Sunset" src="https://image.goat.com/attachments/sunset.jpg">';
  const calls = isolate(t, {}, ({ host }) => {
    if (host.endsWith('.algolia.net'))
      return Response.json({ hits: [hit, { ...hit, name: 'Nike Kobe 6 Arctic Alternate' }] });
    if (host === 'www.goat.com') return new Response(listing);
  });
  const response = await invoke(catalog, { method: 'GET', query: { series: '6', source: 'goat' } });
  assert.equal(response.code, 200);
  assert.equal(calls.length, 2);
  assert.equal(response.data.count, 2);
  const [first, second] = response.data.items;
  assert.equal(first.name.en, hit.name);
  assert.equal(first.slug, 'goat-6-nike-kobe-6-arctic');
  assert.equal(second.sourceUrl, 'https://www.goat.com/sneakers/kobe-6-sunset');
  assert.equal(second.name.en, 'Kobe 6 Sunset');
  for (const item of response.data.items) {
    assert.equal(item.quoteOnly, true);
    assert.equal(item.readyToShip, false);
    assert.equal(item.inventoryVerified, false);
    assert.equal(item.sourceSku, '');
  }
});

test('matching model-only StockX listings stay distinct and remain quote-only', async (t) => {
  const listing = (slug, modelName = 'Kobe 6') => ({
    urlKey: slug,
    modelName,
    imageUrl: 'https://images.stockx.com/images/' + slug + '.jpg',
  });
  const records = [
    listing('nike-kobe-6-city'),
    listing('nike-kobe-6-coast'),
    { ...listing('nike-kobe-6-day'), title: 'Kobe 6 Original Edition', styleId: 'MODEL-100' },
    listing('nike-kobe-9-twilight'),
    listing('unrelated-style'),
    listing('nike-kobe-6-midnight', 'Kobe 9'),
  ];
  const calls = isolate(t, {}, ({ host }) => {
    if (host.endsWith('.algolia.net')) return Response.json({ hits: [] });
    if (host === 'www.goat.com') return new Response('');
    if (host === 'stockx.com')
      return new Response(
        '<script type="application/json">' + JSON.stringify(records) + '</script>',
      );
  });
  const response = await invoke(catalog, { method: 'GET', query: { series: '6' } });
  assert.equal(response.code, 200);
  assert.equal(calls.length, 3);
  assert.equal(response.data.stockxCount, 3);
  assert.deepEqual(
    response.data.items.map((item) => item.name.en),
    ['Nike Kobe 6 City', 'Nike Kobe 6 Coast', 'Kobe 6 Original Edition'],
  );
  for (const [i, item] of response.data.items.entries()) {
    assert.equal(item.sourceUrl, 'https://stockx.com/' + records[i].urlKey);
    assert.equal(item.image, records[i].imageUrl);
    assert.equal(item.sourceSku, records[i].styleId || '');
    assert.equal(item.quoteOnly, true);
    assert.equal(item.readyToShip, false);
    assert.equal(item.inventoryVerified, false);
    assert.equal(item.price, 0);
  }
});

test('an image missing its suffix is rejected before upload even with a valid MIME and body', async (t) => {
  const calls = isolate(t, { ...isolatedDb, TURNSTILE_TEST_MODE: 'true' });
  const response = await invoke(logo, {
    body: {
      idempotencyKey: requestId,
      turnstileToken: 'test-pass',
      files: [{ ...file, name: 'Club badge.' }],
    },
  });
  assert.equal(response.code, 400);
  assert.deepEqual(response.data, { ok: false, error: 'unsupported_file_type' });
  assert.deepEqual(
    calls.map((r) => r.path),
    ['/rest/v1/rpc/consume_edge_rate_limit'],
  );
});

test('a missing client address in forwarded metadata does not block quote validation or expose contact details', async (t) => {
  const calls = isolate(t, isolatedDb);
  const response = await invoke(quote, {
    body: {
      formType: 'teams_wholesale_quote',
      customerName: 'Visitor',
      customerEmail: 'visitor@example.invalid',
    },
    headers: { 'x-forwarded-for': '   ' },
  });
  assert.equal(response.code, 400);
  assert.deepEqual(response.data, { ok: false, error: 'invalid_organization_details' });
  assert.equal(calls.length, 1);
  const limit = JSON.parse(calls[0].init.body);
  assert.equal(limit.p_bucket, 'public-quote');
  assert.match(limit.p_subject_hash, /^[a-f0-9]{64}$/);
  assert.ok(!calls[0].init.body.includes('visitor@example.invalid'));
});

test('an interrupted quote lookup followed by a failed email fallback returns no false confirmation', async (t) => {
  const calls = isolate(t, isolatedDb, ({ host, path }) => {
    if (path === '/rest/v1/quote_requests') {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error());
          },
        }),
      );
    }
    if (host === 'formspree.io') return new Response(null, { status: 503 });
  });
  const response = await invoke(quote, {
    body: {
      idempotencyKey: requestId,
      formType: 'teams_wholesale_quote',
      customerName: 'Visitor',
      customerEmail: 'visitor@example.invalid',
      organization: 'Test Club',
      quantity: 5,
      productGroup: 'Shirts',
    },
  });
  assert.equal(response.code, 503);
  assert.deepEqual(response.data, { ok: false, error: 'quote_request_unavailable' });
  assert.match(response.headers['cache-control'], /no-store/);
  assert.deepEqual(
    calls.map((c) => [c.host, c.method]),
    [
      ['db.invalid', 'POST'],
      ['db.invalid', 'GET'],
      ['formspree.io', 'POST'],
    ],
  );
  assert.equal(calls[1].url.searchParams.get('idempotency_key'), 'eq.' + requestId);
  const fields = new URLSearchParams(calls[2].init.body);
  assert.equal(fields.get('quote_id'), 'email-' + requestId);
  assert.equal(fields.get('persistence_status'), 'email_only_fallback');
});

test('media scan diagnostics retain known status codes and suppress provider details', () => {
  const { errorText } = mediaWorkerInternals;
  assert.equal(errorText(new Error('storage_download_failed:503')), 'storage_download_failed:503');
  assert.equal(
    errorText(new Error('storage_download_failed:503 temporary object name')),
    'scan_worker_unavailable',
  );
  assert.equal(errorText({ message: 'upstream service detail' }), 'scan_worker_unavailable');
});

test('a failed card event with blank currency records only failure analytics', async (t) => {
  const calls = isolate(
    t,
    {
      ...isolatedDb,
      PAYMENTS_WEBHOOK_SECRET: hookSecret,
      BLOB_READ_WRITE_TOKEN: 'fake_local_token_fixture',
    },
    ({ path, host, method }) => {
      if (path === '/rest/v1/rpc/apply_verified_payment_event')
        return Response.json({ payment_status: 'failed' });
      if (host === 'vercel.com' && method === 'PUT') return Response.json({});
    },
  );
  const raw = Buffer.from(
    JSON.stringify({
      id: 'declined-001',
      type: 'payment.failed',
      data: {
        object: {
          amount: 5400,
          currency: ' ',
          metadata: { orderNumber },
          payment_intent: 'sample-failed',
        },
      },
    }),
  );
  const response = await invoke(
    (req, res) =>
      payment(
        {
          ...req,
          async *[Symbol.asyncIterator]() {
            yield raw;
          },
        },
        res,
      ),
    { headers: { 'x-payment-provider': 'online_card', 'x-shababuna-signature': hmac(raw) } },
  );
  assert.equal(response.code, 200);
  assert.equal(response.data.paymentStatus, 'failed');
  assert.equal(response.data.referenceNumber, orderNumber);
  assert.equal(calls.length, 2);
  const rpc = JSON.parse(calls[0].init.body);
  assert.equal(rpc.p_event_status, 'failed');
  assert.equal(rpc.p_currency, '');
  const metric = JSON.parse(calls[1].init.body);
  assert.equal(metric.event_name, 'payment_failed');
  assert.equal(metric.currency, 'USD');
  assert.equal(metric.channel, 'online_card');
  assert.equal(metric.source_event_id, 'declined-001');
});
