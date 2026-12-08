/* Runs before React so the saved Arabic direction is correct from first paint. */
(() => {
  try {
    const language = localStorage.getItem('shababuna-language') === 'ar' ? 'ar' : 'en';
    const root = document.documentElement;
    root.lang = language;
    root.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        const skip = document.getElementById('skip-link');
        if (skip) skip.textContent = language === 'ar' ? 'تخطَّ إلى المحتوى' : 'Skip to content';
      },
      { once: true },
    );
  } catch {
    // Storage can be unavailable in hardened/private contexts; English is the document default.
  }
})();

/* Home-only: reuse the early request for the poster React will display. */
(() => {
  if (window.location.pathname !== '/') return;

  // Keep in sync with the crop selection in CinematicHero.
  const portrait = window.matchMedia?.(
    '(max-width: 600px) and (min-height: 650px) and (max-aspect-ratio: 2/3)',
  ).matches;
  const link = document.createElement('link');
  link.rel = 'preload';
  link.as = 'image';
  link.href = portrait ? '/media/hero-posters/home-portrait.webp' : '/media/hero-posters/home.webp';
  link.fetchPriority = 'high';
  document.head.append(link);
})();
