# Storefront visual review

OpenAI Codex completed the delegated visual review on 20 December 2026. The source revision and individual image digests are recorded in `visual-baselines.json`. The previous snapshot directory did not cover the names Playwright requests. The previous references remain available for historical comparison.

## What changed

- The homepage now shows a responsive poster during first paint and reduced motion. The product rail appears before the editorial photography. Review covered the portrait crop, type over the image, product placement and both reading directions. The first Chromium captures missed some offscreen photography. Those references were rejected and replaced after synchronous image decoding and repaint.
- The collection and product detail views show the public catalogue with no live supply data. Review covered product grids, apparel thumbnails, option controls and the signed-out state. The partner collection is included as a compatibility check.
- Customization, special requests and wholesale use different layouts for the product choices, forms and contact details. Review covered content order and right-to-left layout at phone, tablet and desktop widths.
- The account and checkout references show sign-in and the empty bag. Interactive checks cover filled bags, price review and submission separately.

The comparison uses nine routes in two languages, three widths and seven Linux browser configurations. Contact sheets cover the matrix. Detailed inspection focused on representative mobile, tablet, desktop and home captures. This review does not assert individual human sign-off. The normal welcome prompt is completed for the returning visitor, time is fixed and the browser requests reduced motion. Screenshots use CSS pixels. The pixel difference limit remains 0.015. Missing, extra or unreviewed images fail validation.

## Basketball catalogue review, 1 January 2027

The delegated review compared the offline storefront at `91d63f7` with `110f308` on the four routes that rotate products. A fixed random sequence in the browser test keeps the same assortment on reload. Production rotation remains enabled. The home capture also waits for the light wordmark on the transparent header after scrolling.

The current store shows individual photographed colours and up to 36 cards. Three grade-school listings with adult size mappings are withheld. To isolate their effect on the order of the shop grid, a second local copy of `110f308` excluded exactly those three slugs. Review checked card links, order, photos, the bilingual header, product choices and the reading direction at all three widths. The original snapshot tolerance is unchanged. The subsequent colour-token correction preserves the card background and the computed text colour in both palettes.
