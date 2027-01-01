import { readFileSync } from 'node:fs';
import { describe, expect, it } from './test-api.js';

const sql = readFileSync(
  'supabase/migrations/20260818010000_lha_color_inventory_pools.sql',
  'utf8',
);
const generated = readFileSync('supabase/generated/product_catalog.sql', 'utf8');

describe('LHA shared color-pool transactional inventory', () => {
  it('serializes concurrent orders for one product/color before locking stock rows', () => {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain("v_requested.product_id || ':' || v_pool_key");
    expect(sql).toContain("variant_data->>'inventoryPoolKey' = v_pool_key");
    expect(sql).toContain('order by variant_id');
    expect(sql).toContain('for update');
  });

  it('aggregates all requested sizes in a color before validating and decrementing stock', () => {
    expect(sql).toContain('requested_pools');
    expect(sql).toContain("sum((x->>'quantity')::integer)::integer as quantity");
    expect(sql).toContain('min(pc.inventory_quantity) as available');
    expect(sql).toContain('pc.inventory_quantity - rp.quantity');
  });

  it('isolates the 586 original trusted variants from the added reservation rows', () => {
    const rows = generated.split('\n').filter((line) => line.startsWith("('"));
    const ids = rows.map((row) => row.split("'")[3]);
    const legacy = ids.filter((id) => !/^(bag|molten|padded)-/.test(id));
    expect(legacy).toHaveLength(586);
    expect(new Set(legacy).size).toBe(75);
    expect(rows).toHaveLength(711);
    for (const [prefix, products, variants] of [
      ['bag-', 37, 37],
      ['molten-', 36, 58],
      ['padded-', 6, 30],
    ]) {
      const members = ids.filter((id) => id.startsWith(prefix));
      expect(members).toHaveLength(variants);
      expect(new Set(members).size).toBe(products);
      for (const row of rows.filter((_, i) => ids[i].startsWith(prefix))) {
        expect(row).toContain("'preorder',false,null,");
        expect(row).not.toContain('owner_confirmed_lha_color_stock');
      }
    }
    expect(generated.includes('owner_confirmed_lha_ready')).toBe(false);
    expect(generated).toContain('owner_confirmed_lha_color_stock');
    expect(generated).toContain('inventory_quantity=case');
    expect(generated).toContain(
      'when pc.inventory_tracking=true and pc.inventory_quantity is not null then pc.inventory_quantity',
    );
    expect(generated).toContain('with pool_floor as');
    expect(generated).toContain(
      "variant_data->>'inventorySource'='owner_confirmed_lha_color_stock'",
    );
  });
});
