import { getPaymentAdapter } from './payments/registry.js';
import { artworkReady } from './_store-artwork.js';
import { pendingYouthSizes, publication } from './_catalog-publication.js';
import { products } from './_store-products.js';
import { applyApiHeaders } from './_request-security.js';
import { configured, object, store, type Request, type Response } from './_store.js';

const bankKinds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter(
        (x): x is string =>
          typeof x === 'string' &&
          ['ready', 'reservation', 'wholesale', 'custom', 'gift'].includes(x),
      )
    : [];

const offerFields = [
  'sku',
  'slug',
  'size',
  'color',
  'price',
  'retailPrice',
  'preorder',
  'available',
  'minimum',
  'wholesale',
  'quoteOnly',
  'displayOnly',
  'sharedStock',
  'merchantVariant',
];
const revisionPattern = /^[a-f0-9]{64}$/;

function publicOffer(raw: unknown) {
  const source = object(raw);
  const offer = Object.fromEntries(
    Object.entries(source).filter(
      ([key, value]) =>
        offerFields.includes(key) &&
        (value === null || ['string', 'boolean', 'number'].includes(typeof value)),
    ),
  );
  return source.product === undefined ? offer : { ...offer, ...publication(source) };
}

// Never present part of a contradictory edition. A bad dynamic card should
// not take unrelated catalogues offline. Fail closed for an all-invalid feed.
function publicOffers(variants: unknown[]) {
  const rejected = new Set<unknown>();
  const valid = [];
  for (const row of variants) {
    const source = object(row);
    if (pendingYouthSizes(source.slug)) continue;
    try {
      valid.push(publicOffer(source));
    } catch (error) {
      if (!(error instanceof Error && error.message === 'invalid_publication')) throw error;
      rejected.add(source.slug);
    }
  }
  const offers = valid.filter((row) => !rejected.has(row.slug));
  if (!offers.length && rejected.size) throw new Error('invalid_catalog');
  return offers;
}

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  if (!configured()) return res.status(200).json({ ok: false, configured: false });
  try {
    if (req.query?.revision === '1') {
      const { revision } = await store('catalog-revision', {});
      if (typeof revision !== 'string' || !revisionPattern.test(revision))
        throw new Error('invalid_revision');
      return res.status(200).json({ ok: true, revision });
    }
    // Center Vision already includes every live listing. Only legacy items
    // without a listing need to be requested as display-only previews.
    const reference = products.filter((p) => !p.listingRequired).flatMap((p) => p.skus);
    const { variants, policy, capabilities, site, revision } = await store('catalog', {
      reference,
    });
    const flags = object(capabilities);
    const onlineMethods =
      flags.onlinePayment === true &&
      process.env.SHABABUNA_PROVIDER_READY === 'true' &&
      process.env.SHABABUNA_PAYMENT_CALLBACKS_ENABLED === 'true'
        ? ['online_card', 'libyan_bank_card'].filter((method) => {
            const caps = getPaymentAdapter(method)?.capabilities();
            return caps?.checkout && caps.webhook && caps.retrieve && caps.refund;
          })
        : [];
    if (!Array.isArray(variants)) throw new Error('invalid_catalog');
    return res.status(200).json({
      ok: true,
      variants: publicOffers(variants),
      revision:
        typeof revision === 'string' && revisionPattern.test(revision) ? revision : undefined,
      policy,
      capabilities: {
        // Only eligibility is public. Transfer instructions belong to verified orders.
        cart: flags.cart === true,
        checkout: flags.checkout === true,
        cod: flags.cod === true,
        internationalQuote: flags.internationalQuote === true,
        sharedStock: flags.sharedStock === true,
        bankTransfer: flags.bankTransfer === true,
        bankRequests: flags.bankRequests === true,
        bankCurrency:
          flags.bankCurrency === 'LYD' || flags.bankCurrency === 'USD' ? flags.bankCurrency : null,
        bankKinds: bankKinds(flags.bankKinds),
        bankConfiguredKinds:
          flags.bankConfiguredKinds === undefined
            ? undefined
            : bankKinds(flags.bankConfiguredKinds),
        bankDepositPercent: flags.bankDepositPercent === 100 ? 100 : 50,
        channelRevision: Number.isSafeInteger(flags.channelRevision)
          ? flags.channelRevision
          : undefined,
        onlinePayment: onlineMethods.length > 0,
        onlineMethods,
        artwork: artworkReady(),
        inbox: true,
      },
      site,
    });
  } catch {
    return res.status(503).json({ ok: false });
  }
}
