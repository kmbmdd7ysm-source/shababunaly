import { afterEach, describe, expect, it, vi } from './test-api.js';
import handler from '../api/center-vision-order-lookup.ts';

const originalBase = process.env.CENTER_VISION_API_BASE_URL;
afterEach(() => {
  vi.restoreAllMocks();
  if (originalBase === undefined) delete process.env.CENTER_VISION_API_BASE_URL;
  else process.env.CENTER_VISION_API_BASE_URL = originalBase;
});

function res() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

describe('Center Vision verified Shababuna order status proxy', () => {
  it('rejects malformed order identifiers and customer emails without fetching data', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('unexpected');
    });
    vi.stubGlobal('fetch', fetchMock);
    const response = res();
    await handler(
      { method: 'POST', body: { orderNumber: 'wrong', email: 'not-an-email' } },
      response,
    );
    expect(response.statusCode).toBe(400);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it('does not reveal customer data when the verified upstream order is missing', async () => {
    process.env.CENTER_VISION_API_BASE_URL = 'https://operations.example.invalid/api';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 404, ok: false }));
    const response = res();
    await handler(
      {
        method: 'POST',
        body: { orderNumber: 'SHB-20261008-0000001', email: 'buyer@example.com' },
      },
      response,
    );
    expect(response.statusCode).toBe(404);
    expect(response.body.error).toBe('order_not_found');
  });

  it('only returns authoritative status and shipment fields, never private customer details', async () => {
    process.env.CENTER_VISION_API_BASE_URL = 'https://operations.example.invalid/api/';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({
          externalOrderNumber: 'SHB-20261008-0000001',
          status: 'PROCESSING',
          paymentStatus: 'PAID',
          fulfillmentStatus: 'PARTIAL',
          shipment: { status: 'IN_TRANSIT', trackingNumber: 'TRACK-1' },
          shipments: [
            {
              status: 'IN_TRANSIT',
              trackingNumber: 'TRACK-1',
              notes: 'private',
              packages: [{ contents: 'internal' }],
            },
            { status: 'DELIVERED', trackingNumber: 'TRACK-2', carrier: 'Local', cost: 50 },
            { status: 'DRAFT', trackingNumber: 'TRACK-3' },
          ],
          customerPersonId: 'secret-person-id',
          shippingAddress: { city: 'Tripoli' },
        }),
      }),
    );
    const response = res();
    await handler(
      {
        method: 'POST',
        body: { orderNumber: 'SHB-20261008-0000001', email: 'buyer@example.com' },
      },
      response,
    );
    expect(response.statusCode).toBe(200);
    expect(response.body.status).toBe('PROCESSING');
    expect(String(globalThis.fetch.mock.calls[0][0])).toBe(
      'https://operations.example.invalid/api/v1/public/store/shababuna/order-lookup',
    );
    expect(globalThis.fetch.mock.calls[0][1].redirect).toBe('error');
    expect(response.body.shipment.trackingNumber).toBe('TRACK-1');
    expect(response.body.shipments).toEqual([
      { status: 'IN_TRANSIT', trackingNumber: 'TRACK-1' },
      { status: 'DELIVERED', trackingNumber: 'TRACK-2', carrier: 'Local' },
    ]);
    expect(Object.hasOwn(response.body, 'customerPersonId')).toBe(false);
    expect(Object.hasOwn(response.body, 'shippingAddress')).toBe(false);
  });
  it('keeps order references and email local if the API origin or prefix is unsafe or absent', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('unexpected');
    });
    vi.stubGlobal('fetch', fetchMock);
    for (const base of [
      '',
      'http://operations.example.invalid/api',
      'https://operations.example.invalid',
      'https://operations.example.invalid/api?next=1',
      'https://operations.example.invalid/api#ignore',
      'https://user@operations.example.invalid/api',
      'https://operations.example.invalid/api/v1',
    ]) {
      process.env.CENTER_VISION_API_BASE_URL = base;
      const response = res();
      await handler(
        {
          method: 'POST',
          body: { orderNumber: 'SHB-20261008-0000001', email: 'buyer@example.invalid' },
        },
        response,
      );
      expect(response.statusCode).toBe(503);
      expect(fetchMock.mock.calls).toHaveLength(0);
    }
  });
});
