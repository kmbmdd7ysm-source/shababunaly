import assert from 'node:assert/strict';
import { beforeEach, afterEach } from 'node:test';
import { useIsolatedEnvironment } from './environment.mjs';
let response;
export const calls = [];
const unexpected = [];
export function useMarketplaceFixtures() {
  useIsolatedEnvironment();
  beforeEach(() => {
    calls.length = 0;
    unexpected.length = 0;
    response = null;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input);
      const call = { url, method: init.method || 'GET', init };
      calls.push(call);
      if (url.protocol !== 'https:' || !response) {
        unexpected.push(url.hostname);
        throw Error('unmocked provider');
      }
      const result = await response(call);
      if (result === undefined) {
        unexpected.push(url.hostname);
        throw Error('unrecognized fixture route');
      }
      if (result instanceof Error) throw result;
      if (result instanceof Response) return result;
      return typeof result === 'string' ? new Response(result) : Response.json(result);
    };
  });
  afterEach(() => {
    assert.deepEqual(unexpected, [], 'provider calls must all be handled by a local fixture');
    for (const c of calls)
      assert.ok(
        c.init.signal instanceof AbortSignal,
        'each external request carries a timeout signal',
      );
  });
}
export const provider = (fn) => {
  response = fn;
};
export const text = (body, status = 200, length) =>
  new Response(body, {
    status,
    headers: length ? { 'content-length': String(length) } : {},
  });
export function abortFixture(t) {
  const timers = new Map(),
    delays = [];
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    const key = {};
    timers.set(key, ms);
    delays.push(ms);
    queueMicrotask(() => {
      if (timers.has(key)) fn();
    });
    return key;
  });
  t.mock.method(globalThis, 'clearTimeout', (key) => {
    timers.delete(key);
  });
  provider(
    ({ init }) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
      ),
  );
  return { timers, delays };
}
export const invoke = async (handler, query, method = 'GET') => {
  const res = {
    headers: {},
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(s) {
      this.code = s;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  await handler({ method, query }, res);
  assert.ok(Number.isInteger(res.code), 'missing handler response');
  if (res.code === 204) {
    assert.equal(res.ended, true);
    assert.equal(res.body, undefined);
  } else assert.equal(typeof res.body?.ok, 'boolean');
  return res;
};
export function check(res, code = 200, error) {
  assert.equal(res.code, code);
  if (error) assert.deepEqual({ ok: res.body.ok, error: res.body.error }, { ok: false, error });
  if (code === 405) assert.equal(res.headers.allow, 'GET, HEAD');
  return res.body;
}
export function cached(res) {
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(
    res.headers['cache-control'],
    /^public, max-age=\d+, s-maxage=\d+, stale-while-revalidate=\d+$/,
  );
  assert.match(res.headers['content-type'], /application\/json/);
  return check(res);
}
