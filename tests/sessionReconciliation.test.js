import './setup.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mergeCart,
  mergeIdLists,
  mergeRecent,
  normalizeIds,
  reconcileState,
  RECENT_RETENTION_MS,
} from '../src/services/sync/protocol.ts';
import { readPrivateSession, savePrivateSession } from '../src/services/privateSession.ts';

test('a fresh guest cart and an empty account reconcile without creating saved products', () => {
  assert.deepEqual(normalizeIds(), []);
  assert.deepEqual(mergeIdLists(), []);
  assert.deepEqual(mergeRecent(), []);
  assert.deepEqual(mergeCart(), { items: [], notices: [] });
  assert.deepEqual(reconcileState({}, {}), {
    state: { cart: [], wishlist: [], recentlyViewed: [], preferences: {}, compare: [], version: 1 },
    notices: [],
  });
  const [legacy, existing] = normalizeIds([
    'guest',
    null,
    {},
    { id: 'owner', updatedAt: '2026-01-02' },
  ]);
  assert.equal(legacy.id, 'guest');
  assert.ok(Number.isFinite(Date.parse(legacy.updatedAt)));
  assert.deepEqual(existing, { id: 'owner', updatedAt: '2026-01-02' });
});
test('newer cloud quantities win, stale products produce notices and repeat reconciliation is stable', () => {
  const row = { key: 'k1', id: 'shoe', quantity: 2, price: 100 };
  const older = { ...row, updatedAt: '2026-01-04', quantity: 1, price: 110 };
  const newer = { ...row, updatedAt: '2026-01-05', quantity: 5 };
  const catalogById = new Map([['shoe', { price: 110, stock: 3 }]]);
  const { items, notices } = mergeCart(
    [null, {}, { key: 'empty' }, older, { id: 'gone', key: 'k2' }],
    [newer],
    catalogById,
  );
  assert.deepEqual(items, [{ ...newer, quantity: 3, price: 110, maxStock: 3 }]);
  assert.deepEqual(notices, [
    { code: 'price_changed', id: 'shoe', from: 100, to: 110 },
    { code: 'removed_product', id: 'gone' },
  ]);
  assert.deepEqual(mergeCart(items, items, catalogById), { items, notices: [] });
  const restored = mergeCart([
    { ...row, quantity: 0 },
    { key: 'k2', id: 'socks', maxStock: 2, quantity: 9 },
  ]);
  assert.equal(restored.items[0].updatedAt, new Date(0).toISOString());
  assert.deepEqual(
    restored.items.map((r) => r.quantity),
    [1, 2],
  );
});
test('account reconciliation honors recency, per-field local preferences and comparison limits', () => {
  const now = Date.now();
  const recent = Array.from({ length: 26 }, (_, i) => ({ id: 'row-' + i, timestamp: now - i }));
  const old = { id: 'old', viewedAt: new Date(now - RECENT_RETENTION_MS - 1).toISOString() };
  const boundary = { id: 'boundary', timestamp: now - RECENT_RETENTION_MS };
  assert.deepEqual(mergeRecent([old, boundary], [], now), [boundary]);
  const latest = { id: 'sku', updatedAt: new Date(now).toISOString(), label: 'most recent' };
  const local = {
    version: 3,
    cart: [],
    wishlist: [null, {}, latest, 'wishlist'],
    compare: ['a', 'b', 'c'],
    recentlyViewed: [old],
    preferences: { lang: 'ar' },
  };
  const cloud = {
    version: 6,
    cart: [],
    wishlist: [{ id: 'sku', timestamp: now - 1000 }],
    compare: ['b', 'd', 'e'],
    recently_viewed: recent,
    preferences: { lang: 'en', currency: 'LYD' },
  };
  const { state } = reconcileState(local, cloud);
  assert.equal(state.version, 7);
  assert.deepEqual(state.preferences, { lang: 'ar', currency: 'LYD' });
  assert.deepEqual(
    state.wishlist.map((row) => row.id),
    ['sku', 'wishlist'],
  );
  assert.deepEqual(state.wishlist[0], latest);
  assert.deepEqual(
    state.compare.map((row) => row.id),
    ['b', 'd', 'e', 'a'],
  );
  assert.deepEqual(state.recentlyViewed, recent.slice(0, 24));
  assert.deepEqual(reconcileState({}, { recentlyViewed: [latest] }).state.recentlyViewed, [latest]);
});
test('out-of-order private session saves cannot overwrite a later checkout', async (t) => {
  const slot = 'session-save-order';
  t.after(() => sessionStorage.removeItem(slot));
  await Promise.all([
    savePrivateSession(slot, 'old order'),
    savePrivateSession(slot, 'latest order'),
  ]);
  assert.equal(await readPrivateSession(slot), 'latest order');
  for (const incomplete of [
    null,
    { v: 2 },
    { v: 1 },
    { v: 1, iv: [1] },
    { v: 1, iv: Array(12).fill(0) },
  ]) {
    sessionStorage.setItem(slot, JSON.stringify(incomplete));
    assert.equal(await readPrivateSession(slot), null);
  }
});
for (const fault of ['blocked', 'open error', 'read error', 'empty', 'upgrade']) {
  test('private checkout remains usable when browser key storage reports ' + fault, async (t) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const slot = 'checkout-' + fault;
    t.after(() => {
      sessionStorage.removeItem(slot);
      if (original) Object.defineProperty(globalThis, 'indexedDB', original);
      else delete globalThis.indexedDB;
    });
    let key,
      closed = false;
    const store = {
      add(value, name) {
        assert.equal(name, 'checkout');
        key = value;
      },
      get(name) {
        assert.equal(name, 'checkout');
        const read = { result: key };
        queueMicrotask(() => (fault === 'read error' ? read.onerror() : read.onsuccess()));
        return read;
      },
    };
    const db = {
      createObjectStore: () => store,
      transaction: () => ({ objectStore: () => store }),
      close: () => {
        closed = true;
      },
    };
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open() {
          const request = { result: db };
          queueMicrotask(() => {
            if (fault === 'blocked') return request.onblocked();
            if (fault === 'open error') return request.onerror();
            if (fault === 'upgrade') request.onupgradeneeded();
            request.onsuccess();
          });
          return request;
        },
      },
    });
    const session = await import(
      '../src/services/privateSession.ts?key-store=' + encodeURIComponent(fault)
    );
    await session.savePrivateSession(slot, 'test checkout');
    const persisted = sessionStorage.getItem(slot);
    assert.ok(persisted && !persisted.includes('test checkout'));
    assert.equal(await session.readPrivateSession(slot), 'test checkout');
    assert.equal(closed, !['blocked', 'open error'].includes(fault));
    if (fault === 'upgrade') assert.equal(key.extractable, false);
  });
}
