import { SITE, storefrontOriginFor } from '../src/config.ts';

export function createHomeSchema() {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': ['Organization', 'OnlineStore'],
        name: SITE.name,
        alternateName: SITE.shortName,
        url: SITE.storefrontOrigin,
        logo: `${SITE.storefrontOrigin}${SITE.logo}`,
        description: 'Basketball retail, custom design requests, team supply and wholesale.',
        areaServed: 'Worldwide',
        ...(SITE.email ? { email: SITE.email } : {}),
        ...(Object.values(SITE.social).some(Boolean)
          ? { sameAs: Object.values(SITE.social).filter(Boolean) }
          : {}),
      },
      {
        '@type': 'WebSite',
        name: SITE.name,
        url: SITE.storefrontOrigin,
        potentialAction: {
          '@type': 'SearchAction',
          target: `${SITE.storefrontOrigin}/search?q={query}`,
          'query-input': 'required name=query',
        },
      },
    ],
  };
}

export function createProductSchema(product) {
  if (!product || product.quoteOnly) return null;
  const origin = storefrontOriginFor('/products/' + product.slug);
  const en = (value) => (value && typeof value === 'object' ? (value.en ?? '') : (value ?? ''));
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: en(product.name),
    description: en(product.description),
    sku: product.sku,
    image: product.image.startsWith('http') ? product.image : `${origin}${product.image}`,
    brand: { '@type': 'Brand', name: product.brand || SITE.name },
    offers: {
      '@type': 'Offer',
      priceCurrency: product.currency || SITE.currency,
      price: String(Math.round(Number(product.price))),
      availability:
        product.availability === 'sold-out'
          ? 'https://schema.org/OutOfStock'
          : (product.subcategory === 'bags' ||
                product.listingRequired ||
                product.collection === 'kobe') &&
              product.availability === 'preorder'
            ? 'https://schema.org/PreOrder'
            : 'https://schema.org/InStock',
      url: `${origin}/products/${product.slug}`,
    },
  };
}

export const serializeStructuredData = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
