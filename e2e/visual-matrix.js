export const routes = [
  '/',
  '/shop',
  '/products/all-i-know-is-win-tee',
  '/customize',
  '/special-request',
  '/teams-wholesale',
  '/lha-store',
  '/checkout',
  '/account',
];
export const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'desktop', width: 1440, height: 1000 },
];
export const locales = ['en', 'ar'];
export const visualProjects = [
  'desktop-chromium',
  'desktop-firefox',
  'desktop-webkit',
  'mobile-chromium',
  'mobile-webkit',
  'reduced-motion',
  'arabic-rtl',
];
export function baselineName(route, locale, viewport) {
  const slug = route === '/' ? 'home' : route.slice(1).replaceAll('/', '-');
  return `${slug}-${locale}-${viewport}`;
}
