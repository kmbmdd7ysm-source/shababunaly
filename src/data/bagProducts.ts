// One style and colour per page so every reservation keeps its exact photo and SKU.
const reservationPriceUsd = 70;

const models = {
  varsity: ['Nike', 'Varsity Elite', 'فارسيتي إيليت', 32, '48.5 × 30.5 × 23'],
  varsKay: ['Nike', 'Varsity Elite Kay Yow', 'فارسيتي إيليت كاي ياو', 32, '48.5 × 30.5 × 23'],
  hoops: ['Nike', 'Hoops Elite', 'هوبس إيليت', 32, '48 × 28 × 23'],
  hoopsKay: ['Nike', 'Hoops Elite Kay Yow', 'هوبس إيليت كاي ياو', 32, '48 × 28 × 23'],
  pro: ['Nike', 'Elite Pro', 'إيليت برو', 32, '48.3 × 27.9 × 22.9'],
  old: ['Nike', 'Hoops Elite Pro', 'هوبس إيليت برو', 38, '58.4 × 33 × 22.8'],
  ua: ['Under Armour', 'Hustle 5.0', 'هاسل 5.0', 29, '51 × 32 × 16'],
  mamba: ['Nike', 'Kobe Mamba XI', 'كوبي مامبا XI', 0, '55 × 33 × 18'],
} as const;

type Bag = [keyof typeof models, string, string, string, string, 'jpg' | 'png'];

const styles: Bag[] = [
  ['varsity', 'HM9965-010', 'Black / Metallic Silver', 'أسود وفضي معدني', '#171719', 'jpg'],
  ['varsity', 'HM9965-013', 'Black / Metallic Gold', 'أسود وذهبي معدني', '#171719', 'png'],
  ['varsity', 'HM9965-100', 'White / Black / Metallic Gold', 'أبيض وأسود وذهبي معدني', '#f5f5f5', 'jpg'],
  ['varsity', 'HM9965-480', 'Game Royal / Black / White', 'أزرق ملكي وأسود وأبيض', '#1655a7', 'jpg'],
  ['varsity', 'HM9965-657', 'University Red / Black', 'أحمر وأسود', '#c41930', 'jpg'],
  ['varsity', 'HM9965-011', 'Black / Laser Crimson', 'أسود وأحمر قرمزي', '#171719', 'jpg'],
  ['varsKay', 'HV6635-684', 'Pinksicle / Bold Berry / Metallic Silver', 'وردي وتوتي وفضي معدني', '#dd3e9d', 'jpg'],
  ['hoops', 'DX9786-010', 'Black / Anthracite / Metallic Silver', 'أسود وفحمي وفضي معدني', '#191a1f', 'jpg'],
  ['hoops', 'DX9786-068', 'Iron Grey / Black', 'رمادي حديدي وأسود', '#52535a', 'jpg'],
  ['hoops', 'DX9786-100', 'White / Black / Metallic Gold', 'أبيض وأسود وذهبي معدني', '#f3f3f3', 'jpg'],
  ['hoops', 'DX9786-480', 'Game Royal / Black / White', 'أزرق ملكي وأسود وأبيض', '#1c56ad', 'jpg'],
  ['hoops', 'DX9786-657', 'University Red / Black', 'أحمر وأسود', '#db192b', 'jpg'],
  ['hoops', 'DX9786-011', 'Black / Fierce Pink', 'أسود ووردي فاقع', '#17171b', 'jpg'],
  ['hoops', 'FN0943-010', 'Black / Anthracite / Stadium Green', 'أسود وفحمي وأخضر', '#293332', 'jpg'],
  ['hoops', 'HJ8374-492', 'Blue Void / Black', 'أزرق داكن منقوش وأسود', '#152751', 'jpg'],
  ['hoops', 'FB2823-010', 'Black / White Speckle', 'أسود بنقش أبيض', '#17171d', 'jpg'],
  ['hoops', 'DX9786-699', 'Elemental Pink / Black', 'وردي فاتح وأسود', '#d493a3', 'jpg'],
  ['hoopsKay', 'HF6798-010', 'Black / Pinksicle / White', 'أسود ووردي وأبيض', '#c3306c', 'jpg'],
  ['pro', 'BA6164-014', 'Black / Metallic Cool Grey', 'أسود ورمادي معدني', '#1c1c1d', 'jpg'],
  ['pro', 'BA6164-013', 'Black / White / Metallic Gold', 'أسود وأبيض وذهبي معدني', '#121214', 'jpg'],
  ['pro', 'BA6164-057', 'Gunsmoke / Black / Metallic Cool Grey', 'رمادي دخاني وأسود ورمادي معدني', '#77767e', 'jpg'],
  ['pro', 'BA6164-411', 'Midnight Navy / Black / Metallic Cool Grey', 'كحلي وأسود ورمادي معدني', '#232e48', 'jpg'],
  ['pro', 'BA6164-100', 'White / University Red / Black', 'أبيض وأحمر وأسود', '#f3f3f3', 'jpg'],
  ['old', 'BA5554-011', 'Black / Metallic Cool Grey', 'أسود ورمادي معدني', '#18181a', 'jpg'],
  ['old', 'BA5554-010', 'Black / Metallic Gold / White', 'أسود وذهبي معدني وأبيض', '#121214', 'png'],
  ['old', 'BA5554-657', 'University Red / Black / Metallic Cool Grey', 'أحمر وأسود ورمادي معدني', '#c21e32', 'jpg'],
  ['old', 'BA5554-480', 'Game Royal / Black / Metallic Cool Grey', 'أزرق ملكي وأسود ورمادي معدني', '#1749a2', 'jpg'],
  ['old', 'BA5554-100', 'White / Obsidian / Metallic Cool Grey', 'أبيض وكحلي داكن ورمادي معدني', '#f5f5f5', 'jpg'],
  ['old', 'BA5554-101', 'White / Black', 'أبيض وأسود', '#f5f5f5', 'jpg'],
  ['ua', '1361176-001', 'Black / Metallic Silver', 'أسود وفضي معدني', '#1d1d1f', 'png'],
  ['ua', '1361176-002', 'Black / Graphite Medium Heather', 'أسود ورمادي جرافيت مبرقش', '#585860', 'jpg'],
  ['ua', '1361176-100', 'White / Black', 'أبيض وأسود', '#f3f3f3', 'png'],
  ['ua', '1361176-409', 'Academy / Red / White', 'كحلي وأحمر وأبيض', '#1d2947', 'jpg'],
  ['ua', '1361176-004', 'Black Medium Heather / Metallic Gold Luster', 'أسود مبرقش وذهبي معدني', '#2f333f', 'jpg'],
  ['ua', '1361176-600', 'Red / Metallic Silver', 'أحمر وفضي معدني', '#cd182c', 'jpg'],
  ['ua', '1361176-400', 'Royal / Silver', 'أزرق ملكي وفضي', '#1c3c80', 'jpg'],
  ['mamba', 'BA5132-011', 'Black / Metallic Silver', 'أسود وفضي معدني', '#121315', 'jpg'],
];

export const bagProducts = styles.map(([model, code, en, ar, hex, format]) => {
  const [brand, line, lineAr, litres, dimensions] = models[model];
  const brandAr = brand === 'Nike' ? 'نايكي' : 'أندر آرمور';
  const size = litres ? `${litres}L` : 'OS';
  const alt = {
    en: `${brand} ${line} Backpack${litres ? ' ' + size : ''} — ${en}`,
    ar: `شنطة ظهر ${brandAr} ${lineAr}${litres ? ' ' + litres + ' لتر' : ''} — ${ar}`,
  };
  const name = { en: alt.en, ar: alt.en };
  const image = `/images/products/bags/${code.toLowerCase()}.${format}`;
  const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const description = {
    en: `Preorder only. One size${litres ? ' (' + litres + ' L)' : ''}. Approx. ${dimensions} cm (height × width × depth). Style ${code}.`,
    ar: `${alt.ar}. متوفرة بالحجز فقط. مقاس واحد${litres ? ' بسعة ' + litres + ' لتر' : ''}. الأبعاد التقريبية (الارتفاع × العرض × العمق) \u2066${dimensions}\u2069 سم. كود الموديل \u2066${code}\u2069.`,
  };
  return {
    id: 'bag-' + code.toLowerCase(),
    sku: 'BAG-' + code,
    sourceSku: code,
    slug: key(`${brand} ${line} backpack ${size} ${code}`),
    brand,
    name,
    description,
    productType: brand === 'Nike' ? 'Basketball Backpack' : 'Sports Backpack',
    category: 'accessories',
    subcategory: 'bags',
    collection: 'bags',
    storefronts: ['shop'],
    colors: [{ key: key(en), name: { en, ar }, hex, image }],
    sizes: [size],
    image,
    alt,
    mediaStatus: 'supplied',
    price: reservationPriceUsd,
    retailAvailable: true,
    wholesaleAvailable: false,
    reservationAvailable: true,
    inventorySource: 'supplier_order',
    inventoryVerified: false,
    inventoryTracking: false,
    readyToShip: false,
    minimumOrder: 1,
    tags: [line, brand, 'Backpacks', 'شنط ظهر'],
    keywords: [code, brandAr, lineAr, en, ar, size, 'bag', 'backpack', 'حقيبة', 'حقائب', 'شناطي'],
  };
});
