// Internal style codes identify the pad layout. Do not infer a manufacturer's
// model or certified protection level from the photographs.
const sizes = ['S', 'M', 'L', 'XL', 'XXL'];
const reservationPriceUsd = 25;
const styles = [
  {
    key: 'shorts',
    code: 'SH',
    title: 'Padded Compression Shorts',
    titleAr: 'شورت ضاغط مبطّن',
    en: 'Five pads cover the hips, outer thighs and tailbone. An elastic waistband keeps the fit close.',
    ar: 'شورت ضاغط بخمس حشوات على الوركين وجانبي الفخذين وأسفل الظهر. الخصر مطاطي.',
    views: ['front', 'back', 'left', 'right'],
  },
  {
    key: 'rib-tank',
    code: 'RT',
    title: 'Padded Compression Tank — Ribs & Back',
    titleAr: 'قميص ضاغط بدون أكمام بتبطين الجانبين والظهر',
    en: 'Sleeveless top with two side pads and a lower-back pad. The chest is unpadded.',
    ar: 'قميص ضاغط بدون أكمام، بحشوة على كل جنب وحشوة أسفل الظهر. الصدر بدون تبطين.',
    views: ['front', 'back', 'angle'],
  },
  {
    key: 'short-sleeve',
    code: 'SS',
    title: 'Padded Short Sleeve Compression Shirt',
    titleAr: 'قميص ضاغط مبطّن بكم قصير',
    en: 'Short sleeves with shoulder padding, a diamond-shaped chest panel and pads along the ribs.',
    ar: 'قميص ضاغط بكم قصير، مع تبطين على الكتفين والجانبين وحشوة بشكل مُعيّن على الصدر.',
    views: ['front', 'back'],
  },
  {
    key: 'long-sleeve',
    code: 'LS',
    title: 'Padded Long Sleeve Compression Shirt',
    titleAr: 'قميص ضاغط مبطّن بكم طويل',
    en: 'Long sleeves with a close fit. Textured pads sit across the chest, shoulders, sides and lower back.',
    ar: 'قميص ضاغط بكم طويل وقصّة ملاصقة للجسم، مع تبطين على الصدر والكتفين والجانبين وأسفل الظهر.',
    views: ['front', 'back', 'angle', 'side'],
  },
  {
    key: 'chest-tank',
    code: 'CT',
    title: 'Padded Compression Tank — Chest, Ribs & Back',
    titleAr: 'قميص ضاغط بدون أكمام بتبطين الصدر والجانبين والظهر',
    en: 'Sleeveless top with a diamond-shaped pad across the chest, two rib pads and padding at the lower back.',
    ar: 'قميص ضاغط بدون أكمام، بحشوة بشكل مُعيّن على الصدر وحشوتين على الجانبين وتبطين أسفل الظهر.',
    views: ['front', 'back', 'detail'],
  },
  {
    key: 'tights',
    code: 'TG',
    title: 'Padded Compression Tights',
    titleAr: 'بنطلون ضاغط مبطّن',
    en: 'Long compression tights with separate pads at the hips, outer thighs and knees.',
    ar: 'بنطلون ضاغط طويل بحشوات منفصلة على الوركين وجانبي الفخذين والركبتين.',
    views: ['front', 'back', 'side', 'angle'],
  },
];

export const paddedProducts = styles.map(({ key, code, title, titleAr, en, ar, views }) => {
  const id = 'padded-' + key;
  const [image, ...gallery] = views.map(
    (view) => '/images/products/padded/' + key + '-' + view + '.webp',
  );
  return {
    id,
    slug: id,
    sku: 'SH-PAD-' + code,
    brand: 'Unbranded',
    name: title,
    description: {
      en: en + ' Black. Preorder only. We confirm availability in your size after reservation.',
      ar: ar + ' اللون أسود. متوفر بالحجز فقط، ونؤكد توفّر مقاسك بعد الحجز.',
    },
    category: 'clothing',
    subcategory: 'compression',
    productType: 'Padded Compression',
    collection: 'padded',
    storefronts: ['shop'],
    sizes: [...sizes],
    colors: [{ key: 'black', name: { en: 'Black', ar: 'أسود' }, hex: '#17171a', image }],
    image,
    gallery,
    alt: { en: title + ' in black', ar: titleAr + ' باللون الأسود' },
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
    tags: ['Padded Compression', 'Basketball', 'ملابس ضاغطة', 'ملابس حماية'],
    keywords: [
      titleAr,
      'أسود',
      'ملابس مبطنة',
      'حماية',
      'كرة سلة',
      'باسكت',
      'ضغط',
      'تبطين',
      'padded',
      'basketball',
      'black',
      'honeycomb',
    ],
  };
});
