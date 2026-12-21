import { getPaymentAdapter } from './payments/registry.js';
import { artworkReady } from './_store-artwork.js';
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

export default async function handler(req: Request, res: Response) {
  applyApiHeaders(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  if (!configured()) return res.status(200).json({ ok: false, configured: false });
  try {
    const reference = products.flatMap((p) => p.skus);
    const { variants, policy, capabilities, site } = await store('catalog', { reference });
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
      variants,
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
