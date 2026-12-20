# Storefront visual review

OpenAI Codex completed the delegated visual review on 20 December 2026. The source revision and individual image digests are recorded in `visual-baselines.json`. The previous snapshot directory did not cover the names Playwright requests. The previous references remain available for historical comparison.

## What changed

- The homepage now shows a responsive poster during first paint and reduced motion. The product rail appears before the editorial photography. Review covered the portrait crop, type over the image, product placement and both reading directions. The first Chromium captures missed some offscreen photography. Those references were rejected and replaced after synchronous image decoding and repaint.
- The collection and product detail views show the public catalogue with no live supply data. Review covered product grids, apparel thumbnails, option controls and the signed-out state. The partner collection is included as a compatibility check.
- Customization, special requests and wholesale use different layouts for the product choices, forms and contact details. Review covered content order and right-to-left layout at phone, tablet and desktop widths.
- The account and checkout references show sign-in and the empty bag. Interactive checks cover filled bags, price review and submission separately.

The comparison uses nine routes in two languages, three widths and seven Linux browser configurations. Contact sheets cover the matrix. Detailed inspection focused on representative mobile, tablet, desktop and home captures. This review does not assert individual human sign-off. The normal welcome prompt is completed for the returning visitor, time is fixed and the browser requests reduced motion. Screenshots use CSS pixels. The pixel difference limit remains 0.015. Missing, extra or unreviewed images fail validation.
