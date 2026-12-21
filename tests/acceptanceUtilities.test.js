import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyFactorySpecification,
  canApproveFactory,
  assertNotFactoryApprovedWithoutMetadata,
} from '../src/domain/factory.ts';
import { INVENTORY_STATUSES, isVerifiedReadyToShip } from '../src/domain/inventoryStatuses.ts';
import { recommend } from '../src/utils/recommendations.ts';
import { purgeServiceWorkers } from '../src/utils/unregisterPwa.ts';

// These are synthetic metadata references for the software validator only.
const requiredMetadata = {
  manufacturer: 'sample-factory',
  productTemplate: 'shirt-template',
  sizeGrade: 'size-set-01',
  cadReference: 'sample-cad-01',
  patternReference: 'sample-pattern-01',
  uvMap: 'sample-uv-map',
  fabric: 'sample-fabric',
  iccProfile: 'sample-profile',
  deltaETolerance: 2,
  productionRevision: 'sample-revision-02',
};

test('new designs start as separate concepts and list every missing approval field', () => {
  const first = emptyFactorySpecification();
  first.printZones.push('front');
  first.pantoneTargets.push('sample-color');
  const second = emptyFactorySpecification();
  assert.equal(second.approvalState, 'CONCEPT');
  assert.deepEqual(second.printZones, []);
  assert.deepEqual(second.pantoneTargets, []);
  const result = canApproveFactory(second);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing.sort(), Object.keys(requiredMetadata).sort());
  for (const state of [
    'CONCEPT',
    'CUSTOMER_APPROVED',
    'FACTORY_REVIEW',
    'FACTORY_CHANGES_REQUIRED',
  ]) {
    assert.equal(assertNotFactoryApprovedWithoutMetadata(state, second), state);
  }
  for (const state of ['FACTORY_APPROVED', 'PRODUCTION_READY']) {
    assert.equal(
      assertNotFactoryApprovedWithoutMetadata(state, second),
      'FACTORY_CHANGES_REQUIRED',
    );
  }
});

test('each factory requirement blocks approval independently, including an unselected CAD attachment', () => {
  const spec = {
    ...emptyFactorySpecification(),
    ...requiredMetadata,
    approvalState: 'FACTORY_REVIEW',
  };
  for (const field of Object.keys(requiredMetadata)) {
    const missing = { ...spec, [field]: null };
    assert.deepEqual(canApproveFactory(missing), { ok: false, missing: [field] });
    assert.equal(
      assertNotFactoryApprovedWithoutMetadata('PRODUCTION_READY', missing),
      'FACTORY_CHANGES_REQUIRED',
    );
  }
  const incomplete = { ...spec, productionRevision: '', cadReference: [] };
  assert.deepEqual(canApproveFactory(incomplete), {
    ok: false,
    missing: ['cadReference', 'productionRevision'],
  });
  assert.deepEqual(canApproveFactory(spec), { ok: true, missing: [] });
  for (const state of ['FACTORY_APPROVED', 'PRODUCTION_READY']) {
    assert.equal(assertNotFactoryApprovedWithoutMetadata(state, spec), state);
  }
  assert.equal(spec.approvalState, 'FACTORY_REVIEW');
});

test('ready stock needs both verification and the ready-to-ship decision', () => {
  assert.deepEqual([...INVENTORY_STATUSES].sort(), [
    'COMING_SOON',
    'MADE_TO_ORDER',
    'OUT_OF_STOCK',
    'QUOTE_ONLY',
    'READY_TO_SHIP',
    'SUPPLIER_ORDER',
  ]);
  const stock = { quantityAvailable: 4, inventoryVerified: true, readyToShip: true };
  assert.equal(isVerifiedReadyToShip(stock), true);
  assert.equal(isVerifiedReadyToShip({ ...stock, inventoryVerified: false }), false);
  assert.equal(isVerifiedReadyToShip({ ...stock, readyToShip: false }), false);
  assert.equal(isVerifiedReadyToShip({ quantityOnHand: 10 }), false);
});

test('available stock takes precedence over on-hand stock, with reservations deducted only once', () => {
  const approved = { inventoryVerified: true, readyToShip: true };
  const ready = (amounts) => isVerifiedReadyToShip({ ...approved, ...amounts });
  assert.equal(ready({}), false);
  assert.equal(ready({ quantityOnHand: 1 }), true);
  assert.equal(ready({ quantityOnHand: 4, quantityReserved: 4 }), false);
  assert.equal(ready({ quantityOnHand: 3, quantityReserved: 4 }), false);
  assert.equal(ready({ quantityOnHand: 4, quantityReserved: 3, quantityAvailable: null }), true);
  assert.equal(ready({ quantityOnHand: 4, quantityReserved: 1, quantityAvailable: 0 }), false);
  assert.equal(ready({ quantityOnHand: 4, quantityReserved: 3, quantityAvailable: 1 }), true);
  assert.equal(ready({ quantityAvailable: Number.NaN }), false);
  assert.equal(ready({ quantityAvailable: Infinity }), false);
});

test('recommendations prioritize matching categories, collections and tags without changing the input catalog', () => {
  const current = {
    id: 'current',
    category: 'jerseys',
    collection: 'league',
    tags: ['mesh', 'team'],
  };
  const products = [
    { id: 'plain', category: 'balls' },
    { id: 'cart', category: 'shorts' },
    { id: 'launch', category: 'shoes', newArrival: true },
    { id: 'wishlist', category: 'shorts' },
    { id: 'collection', category: 'shorts', collection: 'league' },
    { id: 'popular', category: 'shoes', bestSeller: true, newArrival: true },
    { id: 'recent', category: 'jerseys' },
    { id: 'tagged', category: 'jerseys', tags: ['mesh', 'team', 'youth'] },
    {
      id: 'match',
      category: 'jerseys',
      collection: 'league',
      tags: ['team'],
      bestSeller: true,
      newArrival: true,
    },
    { ...current, id: 'sold', availability: 'sold-out', bestSeller: true },
    current,
  ];
  const before = structuredClone(products);
  const result = recommend(products, {
    current,
    recent: ['recent', 'wishlist'],
    wishlist: ['wishlist'],
    cart: [{ id: 'cart' }],
  });
  // Recent and wishlist activity for the same item earns one relevance boost.
  assert.deepEqual(
    result.map((row) => row.id),
    ['match', 'tagged', 'recent', 'collection', 'cart', 'popular', 'wishlist', 'launch', 'plain'],
  );
  assert.deepEqual(products, before);
  assert.equal(
    result[0],
    products.find((p) => p.id === 'match'),
  );
});

test('anonymous and incomplete preference snapshots return stable recommendations on tied scores', () => {
  const products = [
    { id: 'b', category: 'shirts' },
    { id: 'a', category: 'shirts' },
    { id: 'gone', availability: 'sold-out' },
  ];
  const expected = ['a', 'b'];
  assert.deepEqual(
    recommend(products).map((x) => x.id),
    expected,
  );
  assert.deepEqual(
    recommend(products, { recent: null, wishlist: null, cart: null }).map((x) => x.id),
    expected,
  );
  assert.deepEqual(recommend([]), []);
});

// The real share and service-worker utilities see this in-memory browser only.
// Install the fake session before importing sharing.ts because analytics.ts
// initializes a commerce session at module load.
function browser(t) {
  const original = new Map();
  function install(name, value) {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    if (value === undefined) delete globalThis[name];
    else Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const sessions = new Map();
  const attempts = [];
  const opened = [];
  let reloads = 0;
  const location = {
    href: 'https://shop.invalid/',
    reload() {
      reloads++;
    },
  };
  const navigator = {};
  t.after(() => {
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    assert.deepEqual(attempts, []);
  });
  install('fetch', async () => {
    attempts.push('fetch');
    throw new Error('Network unavailable in this fixture');
  });
  install('navigator', navigator);
  install('location', location);
  install('window', { navigator, location, open: (...args) => opened.push(args) });
  install('sessionStorage', {
    getItem: (key) => sessions.get(key) ?? null,
    setItem: (key, value) => sessions.set(key, String(value)),
    removeItem: (key) => sessions.delete(key),
  });
  install('caches', undefined);
  return { sessions, navigator, location, opened, reloads: () => reloads };
}

const title = 'طقم الفريق & Away';
const text = 'Size M + L';
const url = 'https://shop.invalid/product/sample?size=M&color=blue#details';

test('native sharing sends only supplied fields, and a cancelled sheet opens no other destination', async (t) => {
  const fixture = browser(t);
  const { share } = await import('../src/utils/sharing.ts');
  const received = [];
  fixture.navigator.share = async (data) => received.push(data);
  assert.equal(await share({ method: 'native', title, text, url }), true);
  await share({ method: 'native', url });
  await share({ method: 'native', text });
  assert.deepEqual(received, [{ title, text, url }, { url }, { text }]);
  fixture.navigator.share = async () => {
    throw new DOMException('Cancelled', 'AbortError');
  };
  await assert.rejects(share({ method: 'native', url }), { name: 'AbortError' });
  assert.deepEqual(fixture.opened, []);
  assert.equal(fixture.location.href, 'https://shop.invalid/');
});

test('copy writes one exact link to the fake clipboard and propagates permission errors', async (t) => {
  const fixture = browser(t);
  const { share } = await import('../src/utils/sharing.ts');
  const writes = [];
  fixture.navigator.clipboard = { writeText: async (value) => writes.push(value) };
  assert.equal(await share({ method: 'copy', url }), true);
  await share({ method: 'copy' });
  assert.deepEqual(writes, [url]);
  fixture.navigator.clipboard.writeText = async () => {
    throw new DOMException('Blocked', 'NotAllowedError');
  };
  await assert.rejects(share({ method: 'copy', url }), { name: 'NotAllowedError' });
  assert.deepEqual(fixture.opened, []);
});

test('share links preserve Arabic, query parameters and fragments and isolate the opener', async (t) => {
  const fixture = browser(t);
  const { share } = await import('../src/utils/sharing.ts');
  for (const method of ['whatsapp', 'facebook', 'x']) await share({ method, title, url });
  await share({ method: 'x', url });
  assert.equal(fixture.opened.length, 4);
  const targets = fixture.opened.map(([href, where, features]) => {
    assert.equal(where, '_blank');
    assert.equal(features, 'noopener,noreferrer');
    return new URL(href);
  });
  const [whatsapp, facebook, x, linkOnly] = targets;
  assert.equal(whatsapp.origin, 'https://wa.me');
  assert.equal(whatsapp.searchParams.get('text'), title + '\n' + url);
  assert.equal(facebook.origin + facebook.pathname, 'https://www.facebook.com/sharer/sharer.php');
  assert.equal(facebook.searchParams.get('u'), url);
  assert.equal(x.origin + x.pathname, 'https://twitter.com/intent/tweet');
  assert.equal(x.searchParams.get('text'), title);
  assert.equal(x.searchParams.get('url'), url);
  assert.equal(linkOnly.searchParams.get('text'), '');
  assert.equal(linkOnly.searchParams.get('url'), url);
});

test('email composes a draft with no recipient inside the fixture only', async (t) => {
  const fixture = browser(t);
  const { share } = await import('../src/utils/sharing.ts');
  for (const subject of [title, undefined]) {
    await share({ method: 'email', title: subject, text, url });
    const draft = new URL(fixture.location.href);
    assert.equal(draft.protocol, 'mailto:');
    assert.equal(draft.pathname, '');
    assert.equal(draft.searchParams.get('subject'), subject ?? '');
    assert.equal(draft.searchParams.get('body'), text + '\n' + url);
  }
  assert.deepEqual(fixture.opened, []);
});

test('missing native support and missing social links do not trigger another app', async (t) => {
  const fixture = browser(t);
  const { share } = await import('../src/utils/sharing.ts');
  await share({ method: 'native', title, url });
  await share({ method: 'facebook', title });
  await share({ method: 'x', title });
  assert.deepEqual(fixture.opened, []);
  assert.equal(fixture.location.href, 'https://shop.invalid/');
});
test('preview cleanup leaves caches alone when service workers are unsupported', async (t) => {
  const fixture = browser(t);
  let reads = 0;
  globalThis.caches = {
    keys: async () => {
      reads++;
      return [];
    },
  };
  await purgeServiceWorkers();
  assert.equal(reads, 0);
  assert.equal(fixture.reloads(), 0);
  assert.equal(fixture.sessions.has('shababuna-sw-purged'), false);
});

test('preview cleanup removes all worker registrations and cache entries before one guarded reload', async (t) => {
  const fixture = browser(t);
  const workers = new Set(['shell', 'assets']);
  const stores = new Set(['shell-v1', 'assets-v2']);
  const events = [];
  fixture.navigator.serviceWorker = {
    controller: {},
    getRegistrations: async () =>
      [...workers].map((name) => ({
        unregister: async () => {
          events.push('unregister ' + name);
          return workers.delete(name);
        },
      })),
  };
  globalThis.caches = {
    keys: async () => [...stores],
    delete: async (key) => {
      events.push('delete ' + key);
      return stores.delete(key);
    },
  };
  const reload = fixture.location.reload;
  fixture.location.reload = () => {
    events.push('reload ' + fixture.sessions.get('shababuna-sw-purged'));
    reload();
  };
  await purgeServiceWorkers();
  await purgeServiceWorkers();
  assert.equal(workers.size, 0);
  assert.equal(stores.size, 0);
  assert.deepEqual(events, [
    'unregister shell',
    'unregister assets',
    'delete shell-v1',
    'delete assets-v2',
    'reload 1',
  ]);
  assert.equal(fixture.reloads(), 1);
});

test('an uncontrolled tab tolerates an expired registration and absent Cache Storage without reloading', async (t) => {
  const fixture = browser(t);
  let calls = 0;
  fixture.navigator.serviceWorker = {
    controller: null,
    getRegistrations: async () => [
      {
        unregister: async () => {
          calls++;
          throw new Error('Registration expired');
        },
      },
    ],
  };
  await purgeServiceWorkers();
  assert.equal(calls, 1);
  assert.equal(fixture.reloads(), 0);
  assert.equal(fixture.sessions.has('shababuna-sw-purged'), false);
});

test('denied registration and cache access cannot put a controlled review tab into a reload loop', async (t) => {
  const fixture = browser(t);
  const attempts = [];
  fixture.navigator.serviceWorker = {
    controller: {},
    getRegistrations: async () => {
      attempts.push('registrations');
      throw new DOMException('Denied', 'SecurityError');
    },
  };
  globalThis.caches = {
    keys: async () => {
      attempts.push('keys');
      throw new DOMException('Denied', 'SecurityError');
    },
  };
  await purgeServiceWorkers();
  await purgeServiceWorkers();
  assert.deepEqual(attempts, ['registrations', 'keys', 'registrations', 'keys']);
  assert.equal(fixture.reloads(), 1);
  assert.equal(fixture.sessions.get('shababuna-sw-purged'), '1');
});
