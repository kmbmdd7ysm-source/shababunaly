import test from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetSupabaseForTests,
  __setSupabaseBuildEnvForTests,
  __setSupabaseClientFactoryForTests,
} from '../src/services/supabase.ts';
import { fetchPublicShippingRates, fetchUsdToLydRate } from '../src/services/commerceSettings.ts';

test('public prices and delivery use read-only RPCs during startup and upgrades', async (t) => {
  t.after(__resetSupabaseForTests);
  __setSupabaseBuildEnvForTests({
    VITE_SUPABASE_URL: 'https://fixture.supabase.co',
    VITE_SUPABASE_ANON_KEY: 'local-synthetic-commerce-test-only',
  });
  const calls = [];
  __setSupabaseClientFactoryForTests(async () => ({
    createClient: () => ({
      rpc: async (...args) => {
        calls.push(args);
        return { data: calls.length === 1 ? { usd_to_lyd_rate: 9 } : { ly: 20, bad: -1 } };
      },
    }),
  }));
  assert.equal(await fetchUsdToLydRate(), 9);
  assert.deepEqual(await fetchPublicShippingRates(), { LY: 20 });
  assert.deepEqual(calls, [
    ['get_public_commerce_settings', {}, { get: true }],
    ['get_public_shipping_rates', {}, { get: true }],
  ]);
});
