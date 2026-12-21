import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const fns = {};
let fn;
let fail,
  tx = [],
  lookups = [],
  unavailable = '';
const fixtureEnv = {
  SUPABASE_URL: 'https://private.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
  EDGE_RATE_LIMIT_SALT: 'standalone',
};
globalThis.Deno = {
  env: { get: (k) => (k === unavailable ? undefined : fixtureEnv[k]) },
  serve: (f) => {
    fn = f;
  },
};
const email = 'guest@example.invalid',
  number = 'SHB-20261221-0000001';
globalThis.edgeClient = (url, key) => {
  assert.equal(key, fixtureEnv.SUPABASE_SERVICE_ROLE_KEY);
  assert.equal(url, fixtureEnv.SUPABASE_URL);
  return {
    auth: {
      async getUser(t) {
        assert.equal(t, 'sample');
        return {
          error: fail === 'auth',
          data: {
            user:
              fail === 'missing'
                ? null
                : {
                    id: 'owner',
                    email: fail === 'mail' ? 'bad' : fail === 'empty-email' ? '' : email,
                  },
          },
        };
      },
    },
    from(table) {
      assert.equal(table, 'orders');
      return {
        select(spec) {
          assert.ok(spec.includes('order_items('));
          assert.ok(!spec.includes('customer_email'));
          return this;
        },
        eq(k, v) {
          lookups.push([k, v]);
          return this;
        },
        is(k, v) {
          lookups.push([k, v]);
          return this;
        },
        maybeSingle() {
          return {
            data: fail === 'empty' ? null : { order_number: number },
            error: fail === 'read',
          };
        },
      };
    },
    async rpc(name, p) {
      if (name === 'consume_edge_rate_limit') {
        assert.match(p.p_subject_hash, /^[0-9a-f]{64}$/);
        assert.ok(['guest-create', 'guest-lookup'].includes(p.p_bucket));
        return { error: fail === 'down', data: fail === 'garbage' ? {} : fail !== 'throttled' };
      }
      assert.equal(name, 'create_order_transactional');
      tx.push(p);
      if (fail === 'invalid') return { error: { message: 'invalid_order' } };
      if (fail === 'bad') return { error: { message: 'internal-detail' } };
      if (fail === 'unknown') return { error: {} };
      return {
        data: {
          duplicate: fail === 'retry',
          order: { order_number: number, shipping_summary: fail === 'retry' ? {} : undefined },
        },
      };
    },
  };
};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'https://esm.sh/@supabase/supabase-js@2')
      return {
        url: 'data:text/javascript,export const createClient = globalThis.edgeClient',
        shortCircuit: true,
      };
    return next(spec, ctx);
  },
});
for (const name of ['create-order', 'create-guest-order', 'lookup-guest-order']) {
  await import('../supabase/functions/' + name + '/index.ts');
  fns[name] = fn;
  assert.equal(typeof fn, 'function');
}
const item = { productId: 'p', variantId: 'v', quantity: 1 },
  base = {
    idempotencyKey: '00000000-0000-4000-8888-000000000000',
    currency: 'USD',
    paymentMethod: 'bank_transfer',
    items: [{ ...item, price: 1 }],
    shipping: {
      firstName: 'One',
      lastName: 'Example',
      country: 'LY',
      line1: 'Local',
      city: 'Tripoli',
    },
    email,
  };
const records = [];
async function run(name, label, status, b = base, headers = {}, method = 'POST') {
  fail = label;
  tx = [];
  lookups = [];
  const h = { authorization: 'Bearer sample', ...headers };
  const res = await fns[name](
    new Request('https://test.invalid/', {
      method,
      headers: h,
      ...(method === 'POST' ? { body: b === null ? '{' : JSON.stringify(b) } : {}),
    }),
  );
  assert.equal(res.status, status, name + ' ' + label);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const r = await res.json();
  assert.doesNotMatch(JSON.stringify(r), /internal-detail|synthetic/);
  records.push([name, label, status]);
  return r;
}
for (const name of Object.keys(fns)) {
  const guest = name === 'create-guest-order',
    lookup = name === 'lookup-guest-order';
  const doc = lookup ? { orderNumber: number, email } : base;
  await run(name, 'get', 405, doc, {}, 'GET');
  await run(name, 'limit', lookup ? 200 : 413, doc, { 'content-length': '100000' });
  await run(name, 'bad JSON', lookup ? 200 : 400, null);
  for (const key of [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    ...(lookup || guest ? ['EDGE_RATE_LIMIT_SALT'] : []),
  ]) {
    unavailable = key;
    await run(name, 'offline ' + key, 503, doc);
    unavailable = '';
  }
  if (!lookup && !guest) {
    await run(name, 'no bearer', 401, doc, { authorization: '' });
    for (const f of ['missing', 'auth', 'mail', 'empty-email']) await run(name, f, 401, doc);
  } else {
    await run(name, 'down', 503, doc, { 'cf-connecting-ip': '192.0.2.2' });
    const limited = await run(name, 'throttled', lookup ? 200 : 429, doc, {
      'x-forwarded-for': '192.0.2.1, 192.0.2.2',
    });
    assert.equal(tx.length + lookups.length, 0);
    if (lookup) assert.equal(limited.order, null);
  }
  if (lookup) {
    await run(name, 'read', 503, doc);
    assert.equal((await run(name, 'empty', 200, doc)).order, null);
    assert.equal((await run(name, 'invalid email', 200, { ...doc, email: 'invalid' })).order, null);
    const r = await run(name, 'read guest', 200, {
      ...doc,
      email: email.toUpperCase(),
      orderNumber: number.toLowerCase(),
    });
    assert.deepEqual(r.order, { order_number: number });
    assert.deepEqual(lookups, [
      ['order_number', number],
      ['customer_email', email],
      ['user_id', null],
    ]);
    continue;
  }
  if (guest) await run(name, 'garbage', 429);
  for (const [scenario, expected] of [
    ['invalid', 400],
    ['bad', 503],
    ['unknown', 503],
  ])
    await run(name, scenario, expected);
  for (const [label, status, payment] of [
    ['new', 201, 'bank_transfer'],
    ['retry', 200, 'bank_transfer'],
    ['regular', 201, 'cash'],
  ]) {
    const r = await run(name, label, status, {
      ...doc,
      paymentMethod: payment,
      email: guest ? '  ' + email.toUpperCase() + ' ' : 'not-account@example.invalid',
    });
    assert.equal(tx.length, 1);
    assert.equal(tx[0].p_user_id, guest ? null : 'owner');
    assert.equal(tx[0].p_customer_email, email);
    assert.deepEqual(tx[0].p_items, [{ ...item, purchaseMode: 'retail' }]);
    assert.equal(tx[0].p_payment_method, 'cash');
    if (payment === 'bank_transfer') {
      assert.equal(tx[0].p_shipping.manualPaymentMethod, payment);
      assert.equal(r.order.payment_method, payment);
      assert.equal(r.order.shipping_summary.manualPaymentMethod, payment);
    } else assert.equal(tx[0].p_shipping.manualPaymentMethod, undefined);
  }
}
assert.equal(records.length, 43);
