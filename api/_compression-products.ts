// sku groups share the same order as the per-colour product galleries.
// The store never supplies prices or stock from this manifest.
export const compressionSizes = ['S', 'M', 'L', 'XL', '2XL', '3XL'];
const models: [model: string, cut: string, slug: string, black: number, white: number][] = [
  ['001', 'SS', 'compression-short-sleeve-001', 4, 4],
  ['003', 'SS', 'compression-short-sleeve-003', 1, 1],
  ['101', 'SS', 'compression-short-sleeve-101', 1, 1],
  ['202', 'SS', 'compression-short-sleeve-202', 3, 3],
  ['203', 'SS', 'compression-short-sleeve-203', 3, 3],
  ['204', 'SS', 'compression-short-sleeve-204', 3, 3],
  ['207', 'SS', 'compression-short-sleeve-207', 4, 3],
  ['210', 'SS', 'compression-short-sleeve-210', 3, 3],
  ['301', 'SS', 'compression-short-sleeve-301', 1, 4],
  ['303', 'SS', 'compression-short-sleeve-303', 3, 1],
  ['002', 'SL', 'compression-sleeveless-002', 1, 0],
  ['006', 'SL', 'compression-sleeveless-006', 0, 4],
  ['009', 'SL', 'compression-sleeveless-009', 3, 0],
  ['102', 'SL', 'compression-sleeveless-102', 2, 2],
  ['201', 'SL', 'compression-sleeveless-201', 3, 3],
  ['205', 'SL', 'compression-sleeveless-205', 3, 3],
  ['206', 'SL', 'compression-sleeveless-206', 2, 3],
  ['208', 'SL', 'compression-sleeveless-208', 3, 3],
  ['209', 'SL', 'compression-sleeveless-209', 3, 3],
  ['302', 'SL', 'compression-sleeveless-302', 3, 3],
  ['801', 'SH', 'compression-shorts-801', 3, 3],
  ['802', 'SH', 'compression-shorts-802', 0, 1],
  ['901', 'SH', 'compression-shorts-901', 3, 3],
  ['903', 'SH', 'compression-shorts-903', 3, 3],
  ['905', 'SH', 'compression-shorts-905', 2, 0],
  ['809', 'QT', 'compression-cropped-809', 1, 0],
  ['902', 'QT', 'compression-cropped-902', 2, 3],
  ['904', 'QT', 'compression-cropped-904', 2, 2],
  ['805', 'OL', 'compression-asymmetric-805', 1, 1],
  ['101-2', 'LS', 'compression-long-sleeve-101-2', 4, 0],
  ['101-3', 'LS', 'compression-long-sleeve-101-3', 1, 1],
  ['102-2', 'LS', 'compression-long-sleeve-102-2', 4, 3],
  ['201-1', 'LS', 'compression-long-sleeve-201-1', 1, 1],
  ['301-1', 'LS', 'compression-long-sleeve-301-1', 3, 3],
  ['301-2', 'LS', 'compression-long-sleeve-301-2', 3, 3],
  ['401-1', 'LS', 'compression-long-sleeve-401-1', 2, 3],
];
export const compressionReferences = models.map(([model, cut, slug, black, white]) => {
  const sku = 'SH-CMP-' + cut + '-' + model;
  const colors = [
    { key: 'black', code: 'BLK', views: black },
    { key: 'white', code: 'WHT', views: white },
  ].filter((color) => color.views > 0);
  return {
    model,
    sku,
    id: slug,
    slug,
    colors,
    retailAvailable: true,
    reservationAvailable: true,
    skus: colors.flatMap(({ code }) =>
      compressionSizes.map((size) => sku + '-' + code + '-' + size),
    ),
  };
});
