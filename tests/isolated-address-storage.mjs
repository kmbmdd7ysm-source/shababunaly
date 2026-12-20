// Import only in the isolated server process used by the paired browser test.
import './browser-network.mjs';
if (process.env.NODE_ENV !== 'test' || process.env.BLOB_READ_WRITE_TOKEN) {
  throw new Error('Use a test process without provider credentials.');
}
process.env.BLOB_READ_WRITE_TOKEN = 'isolated_address_test_fixture';
const network = globalThis.fetch;
const files = new Map();
let version = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers);
  if (headers.get('authorization') === 'Bearer isolated_address_test_fixture') {
    if (
      init?.method === 'GET' &&
      url.origin === 'https://fixture.private.blob.vercel-storage.com'
    ) {
      const key = url.pathname.slice(1);
      const row = files.get(key);
      return row
        ? new Response(row.body, { headers: { etag: row.etag } })
        : new Response(null, { status: 404 });
    }
    if (init?.method === 'POST' && url.href === 'https://vercel.com/api/blob/delete') {
      for (const address of JSON.parse(init.body).urls) {
        const file = new URL(address);
        if (file.origin !== 'https://fixture.private.blob.vercel-storage.com')
          throw new Error('Unexpected fixture deletion');
        files.delete(file.pathname.slice(1));
      }
      return Response.json({ ok: true });
    }
    if (
      init?.method === 'PUT' &&
      url.origin === 'https://vercel.com' &&
      url.pathname === '/api/blob/'
    ) {
      const key = url.searchParams.get('pathname');
      if (
        (!/^users\/[a-f0-9-]+\/(addresses|state|designs)\.json$/.test(key || '') &&
          !/^store-artwork\/[a-f0-9]{64}\.json$/.test(key || '') &&
          !/^proofs\/[a-f0-9]{64}\.json$/.test(key || '') &&
          !/^accounts\/(by-id\/[a-f0-9-]{36}|by-email\/[a-f0-9]{64})\.json$/.test(key || '')) ||
        headers.get('x-vercel-blob-access') !== 'private'
      )
        throw new Error('Unexpected fixture write');
      const prior = files.get(key);
      if (
        prior &&
        (headers.get('x-allow-overwrite') !== '1' ||
          (headers.has('x-if-match') && headers.get('x-if-match') !== prior.etag))
      )
        return new Response(null, { status: 412 });
      const etag = String(++version);
      files.set(key, { etag, body: init.body });
      return Response.json({ etag, pathname: key });
    }
  }
  return network(input, init);
};
