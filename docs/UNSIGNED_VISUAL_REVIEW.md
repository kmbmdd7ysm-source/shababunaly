# Shababuna visual review handoff

The same-repository draft branch `dot/unsigned-visual-review` makes a
`shababuna-unsigned-visual-candidates` artifact in the normal quality job. It
uses the job's locked Playwright browsers, local fixture server and built site.
No pictures or approval fields are written to tracked paths.

1. In the draft's quality run, confirm **Generate and replay unsigned visual
   candidates** passed. Download its separately named artifact.
2. A complete archive contains 378 PNGs (9 routes × 2 languages × 3 viewports
   × 7 Playwright projects), two Playwright reports and
   `unsigned-review-evidence.json`, which links the exact source and names
   each PNG's SHA-256. A partial archive without that evidence isn't ready.
3. A named human must review the images against the intended design and
   approve the final release source and hashes in the standard
   `visual-baselines.json` workflow. Review both languages and phone,
   tablet and desktop. If artwork or markup changes afterward, repeat
   capture/review against the final source. Unsigned images are never
   approved references simply because they were generated or passed replay.

Production comparison still uses the default tracked snapshot folder, does not
write missing references, and retains its existing thresholds and approval gate.

## Supplying photos

Store final product-owned WebP photos under `public/images/products/` and
update the matching product’s `image` and `gallery` in `src/data/`. Use the
SKU and angle in each filename. Do not overwrite the shared SVGs in
`public/images/catalog/`: both the storefront and release validator always
classify that directory as placeholder media. Home hero stills are separate
under `public/media/hero-posters/`. The [production activation guide](PRODUCTION_ACTIVATION.md)
lists the separate poster and video requirements.
