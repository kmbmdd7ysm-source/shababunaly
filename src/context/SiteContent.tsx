import { createContext, useContext } from 'react';

export type SiteBlock = {
  kind: string;
  path: string;
  en: string;
  ar: string;
  titleEn?: string;
  titleAr?: string;
  poster?: string;
  video?: string;
  link?: string;
};
export type Edition = { revision: number; blocks: SiteBlock[] };
export const emptyEdition: Edition = { revision: 0, blocks: [] };
export const SiteContext = createContext<Edition>(emptyEdition);
export const useEdition = () => useContext(SiteContext);

const localPath = /^\/(?:[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*)?$/;
const social =
  /^https:\/\/(?:www\.)?(?:instagram\.com|facebook\.com|youtube\.com|tiktok\.com|x\.com)\/[\w@.\/-]+$/;

// Keep CMS text out of HTML, inline CSS, event handlers and arbitrary destinations.
export function readEdition(value: unknown): Edition {
  const edition = value as Partial<Edition> | null;
  if (
    !edition ||
    !Number.isSafeInteger(edition.revision) ||
    Number(edition.revision) < 0 ||
    !Array.isArray(edition.blocks) ||
    edition.blocks.length > 96
  )
    return emptyEdition;
  const blocks = edition.blocks.filter(
    (b) =>
      b &&
      typeof b.kind === 'string' &&
      typeof b.path === 'string' &&
      localPath.test(b.path) &&
      [b.en, b.ar].every((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 700) &&
      [b.titleEn, b.titleAr].every((v) => v == null || typeof v === 'string') &&
      (!b.link ||
        (typeof b.link === 'string' && (b.kind === 'social' ? social : localPath).test(b.link))) &&
      (!b.poster ||
        (typeof b.poster === 'string' &&
          /^\/(?:media|images|brand)\/(?:[\w-]+\/)*[\w-]+\.(?:webp|avif|png|jpe?g)$/i.test(
            b.poster,
          ))) &&
      (!b.video ||
        (b.poster &&
          typeof b.video === 'string' &&
          /^\/media\/hero-videos\/[\w-]+\.(?:mp4|webm)$/i.test(b.video))),
  );
  return { revision: Number(edition.revision), blocks };
}
export function applyEdition<
  T extends { slug?: string | undefined; legacyLha?: boolean | undefined },
>(products: T[], edition: Edition, path: string) {
  const features = edition.blocks.filter(
    (b) => b.kind === 'feature' && (b.path === path || b.path === '/'),
  );
  if (!edition.blocks.length) return products;
  return products
    .map((product) => {
      if (product.legacyLha || !product.slug) return product;
      const uri = '/products/' + product.slug;
      const copy = edition.blocks.find((b) => b.kind === 'product' && b.path === uri);
      const priority = features.findIndex((b) => b.link === uri);
      return {
        ...product,
        ...(priority < 0 ? {} : { featured: true, editorialRank: priority }),
        ...(copy ? { description: { en: copy.en, ar: copy.ar }, editorialDescription: true } : {}),
      };
    })
    .sort(
      (a, b) =>
        Number(('editorialRank' in a ? a.editorialRank : undefined) ?? 1000) -
        Number(('editorialRank' in b ? b.editorialRank : undefined) ?? 1000),
    );
}
