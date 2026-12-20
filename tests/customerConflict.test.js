import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkpoint, resolveChanges, saveChanges } from '../src/services/sync/resolveChanges.ts';

const line = (id, quantity = 1) => ({ key: id + '-m', id, quantity });
const ids = (list) => list.map((i) => i.id).sort();

test('offline removal and a concurrent purchase stay removed while separate additions survive', () => {
  const base = { cart: [line('bought'), line('deleted')], wishlist: ['old'], version: 3 };
  const local = { cart: [line('bought'), line('here')], wishlist: ['new'] };
  const remote = {
    cart: [line('deleted', 4), line('there')],
    wishlist: ['old', 'there'],
    version: 7,
  };
  const { state } = resolveChanges(base, local, remote);
  assert.deepEqual(ids(state.cart), ['here', 'there']);
  assert.deepEqual(ids(state.wishlist), ['new', 'there']);
  assert.equal(state.version, 8);
  assert.equal(base.cart.length, 2);
  assert.equal(checkpoint({ ...state, profile: { phone: 'private' } }).profile, undefined);
});

test('retry merges with the winning device and never doubles quantities', async () => {
  const base = { version: 2, cart: [line('red')] };
  const local = { ...base, cart: [line('red', 3)] };
  const writes = [];
  const result = await saveChanges(
    base,
    local,
    null,
    new AbortController().signal,
    async () => ({ version: 4, cart: [line('red'), line('blue')] }),
    async (next) => {
      writes.push(next.baseVersion);
      if (writes.length === 1) throw new Error('state_conflict');
      return next;
    },
  );
  assert.deepEqual(writes, [2, 4]);
  assert.equal(result.state.version, 5);
  assert.equal(result.state.cart.find((i) => i.id === 'red').quantity, 3);
  assert.deepEqual(ids(result.state.cart), ['blue', 'red']);
});
test('a session switch during a conflict read stops the retry', async () => {
  const cancel = new AbortController();
  let writes = 0;
  await assert.rejects(
    saveChanges(
      { version: 1 },
      {},
      null,
      cancel.signal,
      async () => {
        cancel.abort();
        return { version: 2 };
      },
      async () => {
        writes++;
        throw new Error('state_conflict');
      },
    ),
    { name: 'AbortError' },
  );
  assert.equal(writes, 1);
});
