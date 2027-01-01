import { useLayoutEffect } from 'react';
import { useEdition } from '../../context/SiteContent';
import { SITE, storefrontOriginFor } from '../../config.ts';
import { useLanguage } from '../../context/LanguageContext';

type SeoProps = {
  title?: string;
  description?: string;
  path?: string;
  image?: string;
  type?: string;
  noindex?: boolean;
};

export default function Seo({
  title = '',
  description = '',
  path = '/',
  image = SITE.defaultOg,
  type = 'website',
  noindex = false,
}: SeoProps) {
  const { lang } = useLanguage();
  const seo = useEdition().blocks.find((b) => b.kind === 'seo' && b.path === path);
  if (seo) {
    title = (lang === 'ar' ? seo.titleAr : seo.titleEn) || title;
    description = lang === 'ar' ? seo.ar : seo.en;
    image = seo.poster || image;
  }
  const canonical = `${storefrontOriginFor(path)}${path === '/' ? '' : path}`;
  const absoluteImage = image?.startsWith('http') ? image : `${storefrontOriginFor(path)}${image}`;
  const siteName = lang === 'ar' ? SITE.nameAr : SITE.name;
  const fullTitle =
    title?.includes(SITE.name) || title?.includes(SITE.nameAr) ? title : `${title} | ${siteName}`;

  // React 19 hoists meta elements. Reuse initial static tags instead of appending conflicting
  // robots or canonical directives when navigating between public and private routes.
  useLayoutEffect(() => {
    document.title = fullTitle;
    const set = (attribute: 'name' | 'property', values: Record<string, string>) => {
      for (const [key, content] of Object.entries(values)) {
        const [first, ...extra] = document.head.querySelectorAll<HTMLMetaElement>(
          `meta[${attribute}="${key}"]`,
        );
        extra.forEach((el) => el.remove());
        const node = first ?? document.head.appendChild(document.createElement('meta'));
        node.setAttribute(attribute, key);
        node.content = content;
      }
    };
    set('name', {
      description,
      robots: noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large',
      'twitter:card': 'summary_large_image',
      'twitter:title': fullTitle,
      'twitter:description': description,
      'twitter:image': absoluteImage,
    });
    const catalogWebp = /\/images\/products\/(?:molten|padded|compression)\//.test(absoluteImage);
    set('property', {
      'og:site_name': siteName,
      'og:type': type,
      'og:url': canonical,
      'og:title': fullTitle,
      'og:description': description,
      'og:image': absoluteImage,
      'og:image:width': '1200',
      'og:image:height': '630',
      'og:image:type': catalogWebp ? 'image/webp' : 'image/png',
      'og:locale': lang === 'ar' ? 'ar_AR' : 'en_US',
      'og:locale:alternate': lang === 'ar' ? 'en_US' : 'ar_AR',
    });
    if (catalogWebp) {
      document.head
        .querySelectorAll('meta[property="og:image:width"], meta[property="og:image:height"]')
        .forEach((node) => node.remove());
    }
    const [first, ...extra] =
      document.head.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]');
    extra.forEach((el) => el.remove());
    const link = first ?? document.head.appendChild(document.createElement('link'));
    link.rel = 'canonical';
    link.href = canonical;
  }, [absoluteImage, canonical, description, fullTitle, lang, noindex, siteName, type]);
  return null;
}

export function organizationSchema(): Array<Record<string, unknown>> {
  const schema: Array<Record<string, unknown>> = [
    {
      '@context': 'https://schema.org',
      '@type': ['Organization', 'OnlineStore'],
      name: SITE.name,
      alternateName: SITE.shortName,
      url: SITE.storefrontOrigin,
      logo: `${SITE.storefrontOrigin}${SITE.logo}`,
      description: 'Basketball retail, custom design requests, team supply and wholesale.',
      areaServed: 'Worldwide',
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE.name,
      url: SITE.storefrontOrigin,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${SITE.storefrontOrigin}/search?q={query}`,
        'query-input': 'required name=query',
      },
    },
  ];
  const organization = schema[0];
  if (organization && SITE.email) organization.email = SITE.email;
  const sameAs = Object.values(SITE.social).filter(Boolean);
  if (organization && sameAs.length) organization.sameAs = sameAs;
  return schema;
}
