// No local storefront test server may relay credentials or customer payloads to a live provider.
const request = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    process.stderr.write('Unconfigured external service blocked in browser tests\n');
    process.exitCode = 1;
    throw new Error('blocked_external_service');
  }
  return request(input, { ...options, redirect: 'error' });
};
