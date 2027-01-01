// One page per model and artwork. Each size has its own Molten item number.
// Center Vision controls the live price and reservation status for every variant.
const reservationPriceUsd = 100;
const models = {
  '5000': [
    'Genuine leather',
    'جلد طبيعي',
    'The leather softens with play.',
    'يصبح الجلد أكثر ليونة مع اللعب.',
  ],
  '4500': [
    'Premium composite leather',
    'جلد مركّب فاخر',
    'Foam backing gives the surface a softer feel.',
    'بطانة إسفنجية لملمس أنعم عند استلام الكرة.',
  ],
  '4000': [
    'Composite leather',
    'جلد مركّب',
    'A textured surface for practice and games.',
    'سطح محبّب للتمارين والمباريات.',
  ],
  '3800': [
    'Synthetic leather',
    'جلد صناعي',
    'A textured cover for everyday training.',
    'سطح محبّب للتمارين اليومية.',
  ],
  '2010': [
    'Rubber',
    'مطاط',
    'Deep channels help guide finger placement.',
    'أخاديد عميقة تساعد على تثبيت الأصابع.',
  ],
  '2000': ['Rubber', 'مطاط', 'A durable cover for regular court use.', 'غطاء متين للعب المتكرر.'],
} as const;

const editions = {
  base: [
    'Basketball',
    'كرة سلة',
    'https://about.fiba.basketball/en/services/equipment-and-venue/partners/92854-molten-corporation',
  ],
  Q5Z: [
    'FIBA World Cup 2027 Qualifiers',
    'تصفيات كأس العالم لكرة السلة 2027',
    'https://www.molten.co.jp/corporate/en/news/pdf/2025_10_09_en.pdf',
  ],
  W6G: [
    "FIBA Women's World Cup 2026",
    'كأس العالم للسيدات 2026 في ألمانيا',
    'https://www.molten.co.jp/corporate/en/news/pdf/2026_03_08_en.pdf',
  ],
  E5Z: [
    'FIBA EuroBasket 2025',
    'بطولة أوروبا 2025',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2024_10_17.pdf',
  ],
  S4F: ['Paris 2024', 'أولمبياد باريس 2024', 'https://shop.moltensports.jp/pages/paris2024'],
  M3P: [
    'FIBA World Cup 2023',
    'كأس العالم لكرة السلة 2023',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2023_04_29.pdf',
  ],
  'M3P-F': [
    'FIBA World Cup 2023 Final',
    'نهائي كأس العالم لكرة السلة 2023',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2023_09_05.pdf',
  ],
  Q2Z: [
    'FIBA World Cup 2023 Qualifiers',
    'تصفيات كأس العالم لكرة السلة 2023',
    'https://www.molten.co.jp/corporate/en/news/pdf/2021_08_31en_01.pdf',
  ],
  W2A: [
    "FIBA Women's World Cup 2022",
    'كأس العالم للسيدات 2022 في أستراليا',
    'https://www.molten.co.jp/corporate/en/news/pdf/2022_03_03en_01.pdf',
  ],
  E2G: [
    'FIBA EuroBasket 2022',
    'بطولة أوروبا 2022',
    'https://www.molten.co.jp/corporate/en/news/pdf/2021_09_02en.pdf',
  ],
  S0J: [
    'FIBA Special Edition 2020',
    'إصدار فيبا الخاص بطوكيو 2020',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2020_03_04.pdf',
  ],
  M9C: [
    'FIBA World Cup China 2019',
    'كأس العالم لكرة السلة 2019 في الصين',
    'https://www.molten.co.jp/corporate/en/news/pdf/2019_03_15en.pdf',
  ],
  BL2: [
    'B.LEAGUE 2026/27',
    'الدوري الياباني 2026–2027',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2026_06_01.pdf',
  ],
  BL1: [
    'B.LEAGUE 2022/23',
    'الدوري الياباني 2022–2023',
    'https://www.molten.co.jp/corporate/jp/news/pdf/2022_09_20.pdf',
  ],
} as const;

// Model, edition, documented sizes and number of distinct product views.
type Ball = [keyof typeof models, keyof typeof editions, string, number];
const selection: Ball[] = [
  ['5000', 'base', '67', 3],
  ['4500', 'base', '67', 2],
  ['4000', 'base', '567', 5],
  ['3800', 'base', '567', 2],
  ['2010', 'base', '567', 2],
  ['2000', 'base', '567', 3],
  ['5000', 'Q5Z', '7', 4],
  ['3800', 'Q5Z', '57', 3],
  ['2000', 'Q5Z', '7', 1],
  ['5000', 'W6G', '6', 4],
  ['3800', 'W6G', '6', 2],
  ['5000', 'E5Z', '7', 5],
  ['3800', 'E5Z', '57', 4],
  ['5000', 'S4F', '67', 4],
  ['3800', 'S4F', '57', 4],
  ['5000', 'M3P', '7', 4],
  ['3800', 'M3P', '57', 3],
  ['2000', 'M3P', '57', 2],
  ['5000', 'M3P-F', '7', 2],
  ['5000', 'Q2Z', '7', 2],
  ['3800', 'Q2Z', '7', 1],
  ['2000', 'Q2Z', '7', 1],
  ['5000', 'W2A', '6', 2],
  ['3800', 'W2A', '6', 1],
  ['2000', 'W2A', '567', 1],
  ['5000', 'E2G', '7', 2],
  ['3800', 'E2G', '7', 1],
  ['2000', 'E2G', '7', 1],
  ['5000', 'S0J', '67', 3],
  ['3800', 'S0J', '57', 3],
  ['2000', 'S0J', '57', 4],
  ['5000', 'M9C', '7', 3],
  ['3800', 'M9C', '7', 1],
  ['2000', 'M9C', '57', 2],
  ['5000', 'BL2', '7', 4],
  ['5000', 'BL1', '7', 3],
];

export const moltenProducts = selection.map(([model, edition, options, views]) => {
  const [materialEn, materialAr, detail, detailAr] = models[model];
  const [event, eventAr, sourceUrl] = editions[edition];
  const standard = edition === 'base';
  const indoor = model === '5000' || model === '4500';
  const game = model === '5000';
  const suffix = standard ? '' : '-' + edition;
  const code = 'BG' + model + suffix;
  const id = 'molten-' + code.toLowerCase();
  const sizes = [...options];
  const sourceSkus = sizes.map((size) => 'B' + size + 'G' + model + suffix);
  const images = Array.from(
    { length: views },
    (_, i) => '/images/products/molten/' + code.toLowerCase() + '-' + (i + 1) + '.webp',
  );
  const [image, ...gallery] = images;
  const label = standard ? event : event + (game ? ' Game Ball' : ' Replica');
  const arabic = standard
    ? eventAr
    : (game ? 'كرة مباريات' : 'نسخة طبق الأصل من كرة') + ' ' + eventAr;
  const name = 'Molten BG' + model + ' ' + label;
  const alt = { en: name, ar: arabic + ' من مولتن BG' + model };
  const use = indoor ? 'Indoor courts' : 'Indoor and outdoor courts';
  const useAr = indoor ? 'للصالات الداخلية' : 'للصالات والملاعب الخارجية';
  const limited = edition === 'M3P-F';
  const description = {
    en: [
      standard ? 'FIBA-approved basketball.' : label + '.',
      materialEn + '.',
      use + '.',
      detail,
      limited ? 'Numbered edition of 1,200. No specific number guaranteed.' : '',
      'Preorder only. Availability of the selected size and edition is subject to confirmation.',
    ]
      .filter(Boolean)
      .join(' '),
    ar: [
      standard ? 'كرة سلة معتمدة من فيبا.' : arabic + '.',
      materialAr + ' ' + useAr + '.',
      detailAr,
      limited ? 'إصدار محدود من 1,200 كرة مرقّمة، من دون ضمان رقم محدد.' : '',
      'بالحجز فقط. نؤكد توفّر الإصدار والمقاس المطلوب بعد الحجز.',
    ]
      .filter(Boolean)
      .join(' '),
  };
  const color = limited
    ? { key: 'orange-gold', name: { en: 'Orange / Gold', ar: 'برتقالي وذهبي' }, hex: '#b04b25' }
    : { key: 'orange-ivory', name: { en: 'Orange / Ivory', ar: 'برتقالي وعاجي' }, hex: '#bd4b29' };
  return {
    id,
    slug: id,
    sku: 'MOL-' + code,
    sourceSkus,
    sourceUrl,
    brand: 'Molten',
    name,
    description,
    productType: 'Basketball',
    category: 'basketballs',
    subcategory: indoor ? 'indoor' : 'indoor-outdoor',
    collection: 'molten',
    storefronts: ['shop'],
    sizes,
    colors: [{ ...color, image }],
    image,
    gallery,
    alt,
    mediaStatus: 'supplied',
    price: reservationPriceUsd,
    retailAvailable: true,
    wholesaleAvailable: false,
    reservationAvailable: true,
    listingRequired: true,
    inventorySource: 'supplier_order',
    inventoryVerified: false,
    inventoryTracking: false,
    readyToShip: false,
    minimumOrder: 1,
    material: { en: materialEn, ar: materialAr },
    features: {
      en: [use, '12 panels', sourceSkus.join(' / ')],
      ar: [useAr, '12 قطعة', sourceSkus.join(' / ')],
    },
    tags: ['Molten', 'BG' + model, event, eventAr, 'Basketball', 'كرة سلة'],
    keywords: [code, model, 'مولتن', 'مولتين', 'كرة', 'كور', 'سلة', 'فيبا', 'FIBA', ...sourceSkus],
  };
});
