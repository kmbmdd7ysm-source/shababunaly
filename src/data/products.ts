import { paddedProducts } from './paddedProducts.ts';
import { moltenProducts } from './moltenProducts.ts';
import { bagProducts as sourceBagProducts } from './bagProducts.ts';
import { products as sourceLhaProducts } from './lhaProducts.ts';
import { kobeGoatProducts as sourceKobeGoatProducts } from './kobeGoatProducts.ts';
import { isProductVisible, isReadyToShipEligible } from '../utils/productEligibility.ts';
import { getRelatedProducts } from '../utils/relatedProducts.ts';
import { roundStorePrice, roundStorePriceDown } from '../config/commerce.ts';

const C = {
  black: { key: 'black', name: { en: 'Black', ar: 'أسود' }, hex: '#101010' },
  white: { key: 'white', name: { en: 'White', ar: 'أبيض' }, hex: '#f4f4f4' },
  grey: { key: 'grey', name: { en: 'Grey', ar: 'رمادي' }, hex: '#8a8a8a' },
  red: { key: 'red', name: { en: 'Red', ar: 'أحمر' }, hex: '#c20f2f' },
  blue: { key: 'blue', name: { en: 'Blue', ar: 'أزرق' }, hex: '#1857a4' },
  green: { key: 'green', name: { en: 'Green', ar: 'أخضر' }, hex: '#167249' },
  orange: { key: 'orange', name: { en: 'Orange', ar: 'برتقالي' }, hex: '#ef6c19' },
  cream: { key: 'cream', name: { en: 'Cream', ar: 'كريمي' }, hex: '#e9e1cf' },
  navy: { key: 'navy', name: { en: 'Navy', ar: 'كحلي' }, hex: '#101d3d' },
};

const APPAREL = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
const SHOES = ['7', '7.5', '8', '8.5', '9', '9.5', '10', '10.5', '11', '12', '13', '14'];

export function verifiedVariantStock({
  input,
  color,
  size,
}: {
  input: Record<string, unknown>;
  color: { key: string };
  size: string;
}): number {
  if (input.inventoryVerified !== true) return 0;
  const directKey = `${color.key}:${size}`;
  const stockByVariant = (input.stockByVariant || {}) as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(stockByVariant, directKey)) {
    return Math.max(0, Number(stockByVariant[directKey]) || 0);
  }
  if (Number.isFinite(Number(input.stockPerVariant)))
    return Math.max(0, Number(input.stockPerVariant));
  return 0;
}

export function normalizeCatalogProduct(input: Record<string, unknown>): Record<string, unknown> {
  const colors =
    Array.isArray(input.colors) && input.colors.length
      ? (input.colors as Array<{ key: string; [k: string]: unknown }>)
      : [C.black];
  const sizes =
    Array.isArray(input.sizes) && input.sizes.length ? (input.sizes as string[]) : ['OS'];
  const inventoryVerified = input.inventoryVerified === true;
  const cleanPrice = roundStorePrice(input.price || 0);
  const cleanWholesalePrice = roundStorePriceDown(input.wholesalePrice || 0);
  const inventoryTracking =
    inventoryVerified && (input.inventoryTracking ?? Boolean(input.readyToShip));
  const variants: Array<Record<string, unknown>> = [];
  colors.forEach((color: { key: string; [k: string]: unknown }) => {
    sizes.forEach((size: string) => {
      const stock = inventoryTracking ? verifiedVariantStock({ input, color, size }) : 0;
      variants.push({
        size,
        color: color.key,
        sku: `${input.sku}-${color.key.toUpperCase()}-${String(size).replace(/[^A-Za-z0-9]/g, '')}`,
        stock,
        active: true,
        inventoryTracking,
        availabilityState:
          input.reservationAvailable === true
            ? 'preorder'
            : inventoryTracking && stock <= 0
              ? 'out_of_stock'
              : 'in_stock',
        readyToShip: Boolean(input.readyToShip && inventoryTracking && stock > 0),
        unitPrice: cleanPrice,
        wholesalePrice: cleanWholesalePrice || null,
      });
    });
  });
  const stock = inventoryTracking
    ? variants.reduce((sum: number, variant) => sum + Number(variant.stock || 0), 0)
    : 0;
  const name =
    typeof input.name === 'string'
      ? { en: input.name, ar: input.name }
      : ((input.name || { en: '', ar: '' }) as { en: string; ar: string });
  const mediaPath = String(input.image || '/images/catalog/equipment.svg');
  const mediaStatus = mediaPath.startsWith('/images/catalog/')
    ? 'placeholder'
    : input.mediaStatus || 'supplied';
  const quoteOnly = input.quoteOnly === true || !(cleanPrice > 0);
  const status = 'active';
  const available = input.available !== false;
  return {
    currency: 'USD',
    collection: 'shababuna',
    storefronts: ['shop'],
    retailAvailable: true,
    wholesaleAvailable: true,
    wholesaleMin: 6,
    customizable: false,
    largeEquipment: false,
    featured: false,
    newArrival: false,
    bestSeller: false,
    inventorySource: inventoryVerified
      ? input.inventorySource || 'verified_inventory'
      : 'supplier_order',
    lowStockThreshold: 3,
    gallery: [],
    related: [],
    material: null,
    fit: null,
    care: null,
    features: { en: [], ar: [] },
    performanceProfile: null,
    positions: [],
    playStyles: [],
    courtTypes: [],
    wideFoot: null,
    weightGrams: null,
    videos: [],
    spin360: [],
    model3d: null,
    ...input,
    price: cleanPrice,
    wholesalePrice: cleanWholesalePrice || null,
    brand: input.brand || 'Shababuna',
    status,
    available,
    comingSoon: false,
    quoteOnly,
    inventoryVerified,
    inventoryTracking,
    manufacturingCountry: input.manufacturingCountry || null,
    cutCountry: input.cutCountry || null,
    sewingCountry: input.sewingCountry || null,
    printingCountry: input.printingCountry || null,
    materialOrigin: input.materialOrigin || null,
    manufacturingClaimStatus: input.manufacturingClaimStatus || 'unverified',
    claimEvidenceReference: input.claimEvidenceReference || null,
    claimVerified: input.claimVerified === true,
    minimumOrder: Number(
      input.minimumOrder ??
        (input.customizable
          ? input.category === 'basketballs'
            ? 6
            : input.category === 'equipment'
              ? 1
              : 10
          : 1),
    ),
    madeInUSA: Boolean(
      input.madeInUSA &&
      input.claimVerified === true &&
      input.category === 'clothing' &&
      (input.brand || 'Shababuna') === 'Shababuna',
    ),
    name,
    colors,
    sizes,
    variants,
    stock,
    availability:
      input.reservationAvailable === true ? 'preorder' : available ? 'in-stock' : 'sold-out',
    readyToShip: Boolean(input.readyToShip && inventoryTracking && stock > 0),
    inventoryLocation: input.inventoryLocation || null,
    deliveryProfile:
      input.readyToShip && inventoryTracking && stock > 0
        ? 'ready'
        : input.deliveryProfile || (quoteOnly ? 'custom' : 'standard'),
    image: mediaPath,
    mediaStatus,
    hoverImage: input.hoverImage || null,
    socialImage: input.socialImage || mediaPath,
    alt: input.alt || {
      en: `${name.en} — Shababuna catalogue image`,
      ar: `${name.en} — صورة كتالوج شبابنا`,
    },
    seoTitle: input.seoTitle || { en: `${name.en} | Shababuna`, ar: `${name.en} | شبابنا` },
    seoDescription: input.seoDescription || input.description,
  };
}

const shababunaProducts = [
  normalizeCatalogProduct({
    id: 's001',
    slug: 'shababuna-pro-game-set',
    sku: 'SHA-GAME-PRO',
    name: 'Shababuna Pro Game Set',
    description: {
      en: 'Basketball jersey and pocket-free shorts. Team pricing available.',
      ar: 'طقم كرة سلة يضم سيريا وشورت بدون جيوب. يتوفر بسعر خاص للفرق.',
    },
    category: 'clothing',
    subcategory: 'game-sets',
    productType: 'Full Game Set',
    price: 95,
    wholesalePrice: 72,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white, C.red, C.blue],
    image: '/images/catalog/apparel.svg',
    readyToShip: true,
    customizable: true,
    featured: true,
    bestSeller: true,
    material: {
      en: 'Lightweight moisture-wicking performance mesh',
      ar: 'شبك أداء خفيف وطارد للرطوبة',
    },
    fit: { en: 'Professional basketball fit', ar: 'قصة كرة سلة احترافية' },
    features: {
      en: [
        'Pocket-free game shorts',
        'Full-colour sublimation available',
        'Designed by Shababuna',
        'Manufacturing origin pending verification',
      ],
      ar: [
        'شورت لعب بدون جيوب',
        'إمكانية طباعة سبلميشن كاملة',
        'من تصميم شبابنا',
        'بلد التصنيع قيد التحقق',
      ],
    },
    sizeGuide: 'shorts',
  }),
  normalizeCatalogProduct({
    id: 's002',
    slug: 'shababuna-elite-game-jersey',
    sku: 'SHA-JER-ELT',
    name: 'Shababuna Elite Game Jersey',
    description: {
      en: 'Lightweight game jersey sold individually or in team quantities, with full custom production available from ten pieces.',
      ar: 'سيريا لعب خفيفة متوفرة بالقطعة أو بكميات الفرق، مع تصنيع مخصص كامل ابتداءً من عشر قطع.',
    },
    category: 'clothing',
    subcategory: 'game-jerseys',
    productType: 'Game Jersey',
    price: 55,
    wholesalePrice: 39,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white, C.blue, C.green],
    image: '/images/catalog/jersey.svg',
    readyToShip: true,
    customizable: true,
    newArrival: true,
    material: { en: 'Performance mesh', ar: 'شبك أداء' },
    fit: { en: 'Pro basketball fit', ar: 'قصة احترافية لكرة السلة' },
    sizeGuide: 'tops',
  }),
  normalizeCatalogProduct({
    id: 's003',
    slug: 'shababuna-court-game-shorts',
    sku: 'SHA-SHT-CRT',
    name: 'Shababuna Court Game Shorts',
    description: {
      en: 'Pocket-free basketball game shorts with a wide performance waistband and team-order pricing.',
      ar: 'شورت لعب كرة سلة بدون جيوب بخصر أداء عريض مع سعر خاص لطلبات الفرق.',
    },
    category: 'clothing',
    subcategory: 'game-shorts',
    productType: 'Game Shorts',
    price: 42,
    wholesalePrice: 30,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white, C.red, C.navy],
    image: '/images/catalog/shorts.svg',
    readyToShip: true,
    customizable: true,
    bestSeller: true,
    sizeGuide: 'shorts',
  }),
  normalizeCatalogProduct({
    id: 's004',
    slug: 'shababuna-reversible-practice-jersey',
    sku: 'SHA-PRC-REV',
    name: 'Shababuna Reversible Practice Jersey',
    description: {
      en: 'Two-sided practice jersey built for daily team training and custom colour production.',
      ar: 'سيريا تمرين بوجهين مصممة للتدريب اليومي للفرق ومتوفرة بتصنيع ألوان مخصص.',
    },
    category: 'clothing',
    subcategory: 'practice-jerseys',
    productType: 'Reversible Practice Jersey',
    price: 38,
    wholesalePrice: 27,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white, C.red, C.blue],
    image: '/images/catalog/training.svg',
    readyToShip: false,
    customizable: true,
    featured: true,
    sizeGuide: 'tops',
  }),
  normalizeCatalogProduct({
    id: 's005',
    slug: 'shababuna-practice-shorts',
    sku: 'SHA-PRC-SHT',
    name: 'Shababuna Practice Shorts',
    description: {
      en: 'Breathable practice shorts for individual players and team orders.',
      ar: 'شورت تمرين خفيف للاعبين وطلبات الفرق.',
    },
    category: 'clothing',
    subcategory: 'practice-shorts',
    productType: 'Practice Shorts',
    price: 32,
    wholesalePrice: 23,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.grey, C.blue],
    image: '/images/catalog/shorts.svg',
    readyToShip: true,
    customizable: true,
    sizeGuide: 'shorts',
  }),
  normalizeCatalogProduct({
    id: 's006',
    slug: 'built-different-performance-tee',
    sku: 'SHA-TEE-BD',
    name: 'Built Different Performance Tee',
    description: {
      en: 'Shababuna performance tee with a clean athletic cut and BUILT DIFFERENT identity.',
      ar: 'تيشيرت أداء من شبابنا بقصة رياضية نظيفة وهوية BUILT DIFFERENT.',
    },
    category: 'clothing',
    subcategory: 't-shirts',
    productType: 'Performance T-Shirt',
    price: 28,
    wholesalePrice: 20,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white, C.grey],
    image: '/images/catalog/training.svg',
    readyToShip: true,
    newArrival: true,
    featured: true,
    sizeGuide: 't-shirts',
  }),
  normalizeCatalogProduct({
    id: 's007',
    slug: 'shababuna-heavyweight-hoodie',
    sku: 'SHA-HOOD-HVY',
    name: 'Shababuna Heavyweight Hoodie',
    description: {
      en: 'Heavyweight hoodie sold individually or in bulk. Team customization available.',
      ar: 'هودي ثقيل بالقطعة والجملة مع إمكانية التخصيص للفرق.',
    },
    category: 'clothing',
    subcategory: 'hoodies',
    productType: 'Hoodie',
    price: 78,
    wholesalePrice: 56,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.grey, C.cream],
    image: '/images/catalog/hoodie.svg',
    readyToShip: false,
    customizable: true,
    sizeGuide: 'hoodies',
  }),
  normalizeCatalogProduct({
    id: 's008',
    slug: 'shababuna-travel-pants',
    sku: 'SHA-PANT-TRV',
    name: 'Shababuna Travel Pants',
    description: {
      en: 'Relaxed team travel pants with clean branding and wholesale pricing.',
      ar: 'سروال سفر مريح للفرق بتصميم نظيف وسعر خاص للجملة.',
    },
    category: 'clothing',
    subcategory: 'pants',
    productType: 'Team Pants',
    price: 62,
    wholesalePrice: 44,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.grey, C.navy],
    image: '/images/catalog/pants.svg',
    readyToShip: false,
    customizable: true,
    sizeGuide: 'pants',
  }),
  normalizeCatalogProduct({
    id: 's009',
    slug: 'shababuna-team-tracksuit',
    sku: 'SHA-TRK-PRO',
    name: 'Shababuna Team Tracksuit',
    description: {
      en: 'Full team tracksuit designed for travel, warm-up and staff use.',
      ar: 'بدلة رياضية كاملة للفرق مصممة للسفر والإحماء والطاقم.',
    },
    category: 'clothing',
    subcategory: 'tracksuits',
    productType: 'Tracksuit',
    price: 118,
    wholesalePrice: 86,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.grey, C.navy],
    image: '/images/catalog/apparel.svg',
    readyToShip: false,
    customizable: true,
    featured: true,
  }),
  normalizeCatalogProduct({
    id: 's010',
    slug: 'shababuna-compression-top',
    sku: 'SHA-CMP-TOP',
    name: 'Shababuna Compression Top',
    description: {
      en: 'Basketball compression base layer for training and games.',
      ar: 'طبقة ضغط أساسية لكرة السلة للتمرين والمباريات.',
    },
    category: 'clothing',
    subcategory: 'compression',
    productType: 'Compression Top',
    price: 32,
    wholesalePrice: 23,
    wholesaleMin: 10,
    sizes: APPAREL,
    colors: [C.black, C.white],
    image: '/images/catalog/training.svg',
    readyToShip: true,
    sizeGuide: 'tops',
  }),
  normalizeCatalogProduct({
    id: 's011',
    slug: 'shababuna-pro-basketball-socks',
    sku: 'SHA-SOCK-PRO',
    name: 'Shababuna Pro Basketball Socks',
    description: {
      en: 'Cushioned basketball socks available by the pair and in team quantities.',
      ar: 'جوارب كرة سلة مبطنة متوفرة بالزوج وبكميات الفرق.',
    },
    category: 'clothing',
    subcategory: 'socks',
    productType: 'Basketball Socks',
    price: 9,
    wholesalePrice: 6,
    wholesaleMin: 12,
    sizes: ['S/M', 'L/XL'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: true,
    customizable: true,
    bestSeller: true,
  }),

  ...[
    [
      's020',
      'nike-in-court-basketball-shoe',
      'SHA-SHO-NIK',
      'Nike In-Court Basketball Shoe',
      'Nike',
      'in-court',
      165,
      true,
    ],
    [
      's021',
      'adidas-in-court-basketball-shoe',
      'SHA-SHO-ADI',
      'adidas In-Court Basketball Shoe',
      'adidas',
      'in-court',
      150,
      true,
    ],
    [
      's022',
      'jordan-in-court-basketball-shoe',
      'SHA-SHO-JOR',
      'Jordan In-Court Basketball Shoe',
      'Jordan',
      'in-court',
      175,
      false,
    ],
    [
      's023',
      'under-armour-in-court-basketball-shoe',
      'SHA-SHO-UA',
      'Under Armour In-Court Basketball Shoe',
      'Under Armour',
      'in-court',
      145,
      true,
    ],
    [
      's024',
      'puma-in-court-basketball-shoe',
      'SHA-SHO-PUM',
      'Puma In-Court Basketball Shoe',
      'Puma',
      'in-court',
      135,
      false,
    ],
    [
      's025',
      'new-balance-in-court-basketball-shoe',
      'SHA-SHO-NB',
      'New Balance In-Court Basketball Shoe',
      'New Balance',
      'in-court',
      155,
      false,
    ],
    [
      's026',
      'li-ning-in-court-basketball-shoe',
      'SHA-SHO-LN',
      'Li-Ning In-Court Basketball Shoe',
      'Li-Ning',
      'in-court',
      180,
      false,
    ],
    [
      's027',
      'anta-in-court-basketball-shoe',
      'SHA-SHO-ANT',
      'ANTA In-Court Basketball Shoe',
      'ANTA',
      'in-court',
      160,
      false,
    ],
    [
      's028',
      'peak-in-court-basketball-shoe',
      'SHA-SHO-PEA',
      'Peak In-Court Basketball Shoe',
      'Peak',
      'in-court',
      125,
      false,
    ],
    [
      's029',
      '361-in-court-basketball-shoe',
      'SHA-SHO-361',
      '361° In-Court Basketball Shoe',
      '361°',
      'in-court',
      130,
      false,
    ],
  ].map(([id, slug, sku, name, brand, subcategory, price, readyToShip]) =>
    normalizeCatalogProduct({
      id,
      slug,
      sku,
      name,
      brand,
      description: {
        en: `${brand} basketball shoes.`,
        ar: `أحذية كرة سلة من ${brand}.`,
      },
      category: 'footwear',
      subcategory,
      productType: 'Basketball Shoe',
      price: Number(price),
      wholesalePrice: Math.round(Number(price) * 0.82),
      wholesaleMin: 6,
      sizes: SHOES,
      colors: [C.black, C.white, C.red],
      image: '/images/catalog/shoe.svg',
      readyToShip,
      newArrival: true,
    }),
  ),
  normalizeCatalogProduct({
    id: 's030',
    slug: 'nike-off-court-basketball-shoe',
    sku: 'SHA-LIFE-NIK',
    name: 'Nike Off-Court Basketball Shoe',
    brand: 'Nike',
    description: {
      en: 'Basketball lifestyle footwear for travel and everyday wear.',
      ar: 'حذاء لايف ستايل لكرة السلة للسفر والاستخدام اليومي.',
    },
    category: 'footwear',
    subcategory: 'off-court',
    productType: 'Lifestyle Shoe',
    price: 125,
    wholesalePrice: 102,
    wholesaleMin: 6,
    sizes: SHOES,
    colors: [C.black, C.white, C.grey],
    image: '/images/catalog/lifestyle-shoe.svg',
    readyToShip: true,
  }),
  normalizeCatalogProduct({
    id: 's031',
    slug: 'shababuna-recovery-slides',
    sku: 'SHA-SLD-REC',
    name: 'Shababuna Recovery Slides',
    description: {
      en: 'Comfort slides for recovery, travel and team use.',
      ar: 'شبشب مريح للاستشفاء والسفر واستخدام الفرق.',
    },
    category: 'footwear',
    subcategory: 'off-court',
    productType: 'Slides',
    price: 42,
    wholesalePrice: 29,
    wholesaleMin: 10,
    sizes: ['7', '8', '9', '10', '11', '12', '13'],
    colors: [C.black, C.white],
    image: '/images/catalog/lifestyle-shoe.svg',
    readyToShip: true,
    customizable: true,
  }),

  normalizeCatalogProduct({
    id: 's040',
    slug: 'shababuna-elite-basketball-backpack',
    sku: 'SHA-BAG-ELT',
    name: 'Shababuna Elite Basketball Backpack',
    description: {
      en: 'Large basketball backpack with dedicated ball and shoe storage.',
      ar: 'حقيبة ظهر كبيرة لكرة السلة بمكان مخصص للكرة والحذاء.',
    },
    category: 'accessories',
    subcategory: 'bags',
    productType: 'Basketball Backpack',
    price: 68,
    wholesalePrice: 49,
    wholesaleMin: 10,
    sizes: ['OS'],
    colors: [C.black, C.grey, C.red],
    image: '/images/catalog/bag.svg',
    readyToShip: true,
    customizable: true,
    bestSeller: true,
  }),
  normalizeCatalogProduct({
    id: 's041',
    slug: 'shababuna-team-duffle',
    sku: 'SHA-BAG-DUF',
    name: 'Shababuna Team Duffle',
    description: {
      en: 'Team travel duffle available in retail, wholesale and custom club production.',
      ar: 'حقيبة سفر للفرق متوفرة بالقطعة والجملة والتصنيع المخصص.',
    },
    category: 'accessories',
    subcategory: 'bags',
    productType: 'Duffle Bag',
    price: 72,
    wholesalePrice: 52,
    wholesaleMin: 10,
    sizes: ['OS'],
    colors: [C.black, C.navy],
    image: '/images/catalog/bag.svg',
    readyToShip: false,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's042',
    slug: 'shababuna-performance-arm-sleeve',
    sku: 'SHA-SLV-ARM',
    name: 'Shababuna Performance Arm Sleeve',
    description: {
      en: 'Stretch performance arm sleeve for practice and games.',
      ar: 'سليف ذراع مرن للأداء في التمرين والمباريات.',
    },
    category: 'accessories',
    subcategory: 'sleeves',
    productType: 'Arm Sleeve',
    price: 18,
    wholesalePrice: 12,
    wholesaleMin: 12,
    sizes: ['S/M', 'L/XL'],
    colors: [C.black, C.white, C.red, C.blue],
    image: '/images/catalog/sleeve.svg',
    readyToShip: true,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's043',
    slug: 'basketball-ankle-support',
    sku: 'SHA-SUP-ANK',
    name: 'Basketball Ankle Support',
    brand: 'Shababuna',
    description: {
      en: 'Supportive basketball ankle brace for training and competition.',
      ar: 'دعامة كاحل داعمة لكرة السلة للتمرين والمنافسة.',
    },
    category: 'accessories',
    subcategory: 'supports',
    productType: 'Ankle Support',
    price: 29,
    wholesalePrice: 22,
    wholesaleMin: 6,
    sizes: ['S', 'M', 'L', 'XL'],
    colors: [C.black],
    image: '/images/catalog/sleeve.svg',
    readyToShip: true,
  }),
  normalizeCatalogProduct({
    id: 's044',
    slug: 'shababuna-team-towel',
    sku: 'SHA-TWL-TEAM',
    name: 'Shababuna Team Towel',
    description: {
      en: 'Performance towel available individually or with custom team branding from ten pieces.',
      ar: 'منشفة أداء متوفرة بالقطعة أو بشعار الفريق ابتداءً من عشر قطع.',
    },
    category: 'accessories',
    subcategory: 'towels',
    productType: 'Team Towel',
    price: 16,
    wholesalePrice: 10,
    wholesaleMin: 10,
    sizes: ['OS'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: true,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's045',
    slug: 'custom-team-sticker-pack',
    sku: 'SHA-STK-TEAM',
    name: 'Custom Team Sticker Pack',
    description: {
      en: 'Durable custom club and academy sticker packs.',
      ar: 'حزم لاصقات متينة بتصميم مخصص للأندية والأكاديميات.',
    },
    category: 'accessories',
    subcategory: 'stickers-patches',
    productType: 'Stickers',
    price: 12,
    wholesalePrice: 7,
    wholesaleMin: 20,
    sizes: ['OS'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: false,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's046',
    slug: 'basketball-training-cone-set',
    sku: 'SHA-TRN-CONE',
    name: 'Basketball Training Cone Set',
    description: {
      en: 'Compact court cone set for skills and footwork sessions.',
      ar: 'مجموعة أقماع مدمجة لتدريبات المهارات وحركة القدمين.',
    },
    category: 'accessories',
    subcategory: 'training-accessories',
    productType: 'Training Cones',
    price: 24,
    wholesalePrice: 18,
    wholesaleMin: 6,
    sizes: ['OS'],
    colors: [C.orange],
    image: '/images/catalog/equipment.svg',
    readyToShip: true,
  }),
  normalizeCatalogProduct({
    id: 's047',
    slug: 'shababuna-court-cap',
    sku: 'SHA-CAP-CRT',
    name: 'Shababuna Court Cap',
    description: {
      en: 'Structured basketball lifestyle cap available by the piece, wholesale and with team customization.',
      ar: 'قبعة بطابع كرة السلة متوفرة بالقطعة والجملة وبتخصيص الفرق.',
    },
    category: 'accessories',
    subcategory: 'headwear',
    productType: 'Cap',
    price: 26,
    wholesalePrice: 18,
    wholesaleMin: 10,
    sizes: ['OS'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: true,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's048',
    slug: 'shababuna-performance-bottle',
    sku: 'SHA-BTL-PRO',
    name: 'Shababuna Performance Bottle',
    description: {
      en: 'Reusable court bottle available individually and with custom team identity from ten pieces.',
      ar: 'قنينة رياضية قابلة لإعادة الاستخدام، متوفرة بالقطعة وبتصميم الفريق ابتداءً من عشر قطع.',
    },
    category: 'accessories',
    subcategory: 'bottles',
    productType: 'Water Bottle',
    price: 18,
    wholesalePrice: 12,
    wholesaleMin: 10,
    sizes: ['750ML'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: true,
    customizable: true,
  }),
  normalizeCatalogProduct({
    id: 's049',
    slug: 'custom-woven-team-patch',
    sku: 'SHA-PAT-WOV',
    name: 'Custom Woven Team Patch',
    description: {
      en: 'Woven patch for clubs and academies. Minimum order of 20.',
      ar: 'شارة منسوجة للأندية والأكاديميات. الحد الأدنى للطلب 20 قطعة.',
    },
    category: 'accessories',
    subcategory: 'stickers-patches',
    productType: 'Woven Patch',
    price: 9,
    wholesalePrice: 5,
    wholesaleMin: 20,
    minimumOrder: 20,
    sizes: ['OS'],
    colors: [C.black, C.white],
    image: '/images/catalog/accessories.svg',
    readyToShip: false,
    customizable: true,
  }),

  normalizeCatalogProduct({
    id: 's050',
    slug: 'molten-indoor-game-basketball',
    sku: 'SHA-BAL-MOL',
    name: 'Molten Indoor Game Basketball',
    brand: 'Molten',
    description: {
      en: 'Indoor basketball available by the piece and at a lower wholesale price from six balls.',
      ar: 'كرة سلة داخلية متوفرة بالقطعة وبسعر جملة أقل ابتداءً من ست كرات.',
    },
    category: 'basketballs',
    subcategory: 'indoor',
    productType: 'Basketball',
    price: 78,
    wholesalePrice: 65,
    wholesaleMin: 6,
    sizes: ['6', '7'],
    colors: [C.orange],
    image: '/images/catalog/ball.svg',
    readyToShip: true,
    bestSeller: true,
  }),
  normalizeCatalogProduct({
    id: 's051',
    slug: 'wilson-indoor-outdoor-basketball',
    sku: 'SHA-BAL-WIL',
    name: 'Wilson Indoor / Outdoor Basketball',
    brand: 'Wilson',
    description: {
      en: 'Versatile basketball sold individually and in six-ball wholesale quantities.',
      ar: 'كرة متعددة الاستخدامات متوفرة بالقطعة وبالجملة ابتداءً من ست كرات.',
    },
    category: 'basketballs',
    subcategory: 'indoor-outdoor',
    productType: 'Basketball',
    price: 52,
    wholesalePrice: 41,
    wholesaleMin: 6,
    sizes: ['5', '6', '7'],
    colors: [C.orange],
    image: '/images/catalog/ball.svg',
    readyToShip: true,
  }),
  normalizeCatalogProduct({
    id: 's052',
    slug: 'spalding-outdoor-basketball',
    sku: 'SHA-BAL-SPA',
    name: 'Spalding Outdoor Basketball',
    brand: 'Spalding',
    description: {
      en: 'Outdoor basketball available individually or by the case.',
      ar: 'كرة سلة خارجية متوفرة بالقطعة أو بالكرتونة.',
    },
    category: 'basketballs',
    subcategory: 'outdoor',
    productType: 'Basketball',
    price: 39,
    wholesalePrice: 30,
    wholesaleMin: 6,
    sizes: ['5', '6', '7'],
    colors: [C.orange],
    image: '/images/catalog/ball.svg',
    readyToShip: true,
  }),
  normalizeCatalogProduct({
    id: 's053',
    slug: 'shababuna-custom-team-basketball',
    sku: 'SHA-BAL-CUS',
    name: 'Shababuna Custom Team Basketball',
    description: {
      en: 'Custom basketball with club identity, available from six balls.',
      ar: 'كرة سلة بتصميم وهوية النادي متوفرة ابتداءً من ست كرات.',
    },
    category: 'basketballs',
    subcategory: 'custom-balls',
    productType: 'Custom Basketball',
    price: 62,
    wholesalePrice: 48,
    wholesaleMin: 6,
    minimumOrder: 6,
    sizes: ['5', '6', '7'],
    colors: [C.orange, C.black],
    image: '/images/catalog/custom.svg',
    readyToShip: false,
    customizable: true,
  }),

  normalizeCatalogProduct({
    id: 's060',
    slug: 'competition-basketball-hoop-system',
    sku: 'SHA-HOP-CMP',
    name: 'Competition Basketball Hoop System',
    description: {
      en: 'Competition hoop system. Minimum order of one. Shipping and installation quoted separately.',
      ar: 'منظومة سلة منافسات متوفرة بعرض سعر. الحد الأدنى وحدة واحدة، ويتم حساب الشحن والتركيب بشكل منفصل.',
    },
    category: 'equipment',
    subcategory: 'hoops-backboards',
    productType: 'Basketball Hoop',
    price: 1800,
    wholesalePrice: 1650,
    wholesaleMin: 1,
    minimumOrder: 1,
    sizes: ['OS'],
    colors: [C.black],
    image: '/images/catalog/hoop.svg',
    readyToShip: false,
    largeEquipment: true,
    quoteOnly: true,
    featured: true,
  }),
  normalizeCatalogProduct({
    id: 's061',
    slug: 'tempered-glass-backboard',
    sku: 'SHA-BRD-GLS',
    name: 'Tempered Glass Backboard',
    description: {
      en: 'Tempered-glass backboard supplied by quotation with technical specifications available on request.',
      ar: 'بورد زجاج مقوى متوفر بعرض سعر، مع المواصفات الفنية عند الطلب.',
    },
    category: 'equipment',
    subcategory: 'hoops-backboards',
    productType: 'Backboard',
    price: 490,
    wholesalePrice: 450,
    wholesaleMin: 1,
    minimumOrder: 1,
    sizes: ['OS'],
    colors: [C.white],
    image: '/images/catalog/hoop.svg',
    largeEquipment: true,
    quoteOnly: true,
  }),
  normalizeCatalogProduct({
    id: 's062',
    slug: 'professional-spring-rim',
    sku: 'SHA-RIM-PRO',
    name: 'Professional Spring Rim',
    description: {
      en: 'Solid professional spring rim with net and mounting hardware.',
      ar: 'ريم احترافي قوي بنظام زنبرك مع الشبكة وملحقات التركيب.',
    },
    category: 'equipment',
    subcategory: 'rims-nets',
    productType: 'Rim',
    price: 165,
    wholesalePrice: 145,
    wholesaleMin: 2,
    sizes: ['OS'],
    colors: [C.orange],
    image: '/images/catalog/hoop.svg',
    readyToShip: false,
  }),
  normalizeCatalogProduct({
    id: 's063',
    slug: '24-second-shot-clock-set',
    sku: 'SHA-CLK-24',
    name: '24-Second Shot Clock Set',
    description: {
      en: 'Basketball shot-clock set. Request a quote for pricing.',
      ar: 'طقم ساعات 24 ثانية لكرة السلة متوفر بعرض سعر.',
    },
    category: 'equipment',
    subcategory: 'scoreboards-shot-clocks',
    productType: 'Shot Clock',
    price: 2400,
    wholesalePrice: 2200,
    wholesaleMin: 1,
    sizes: ['OS'],
    colors: [C.black],
    image: '/images/catalog/shot-clock.svg',
    largeEquipment: true,
    quoteOnly: true,
  }),
  normalizeCatalogProduct({
    id: 's064',
    slug: 'basketball-ball-cart',
    sku: 'SHA-CART-BAL',
    name: 'Basketball Ball Cart',
    description: {
      en: 'Portable basketball cart for teams, academies and training facilities.',
      ar: 'عربة كرات متنقلة للفرق والأكاديميات ومراكز التدريب.',
    },
    category: 'equipment',
    subcategory: 'ball-carts',
    productType: 'Ball Cart',
    price: 260,
    wholesalePrice: 220,
    wholesaleMin: 2,
    sizes: ['OS'],
    colors: [C.black],
    image: '/images/catalog/equipment.svg',
    readyToShip: false,
  }),
  normalizeCatalogProduct({
    id: 's066',
    slug: 'professional-court-padding-set',
    sku: 'SHA-CRT-PAD',
    name: 'Professional Court Padding Set',
    description: {
      en: 'Protective court and hoop padding supplied for clubs and facilities, with custom branding available by quotation.',
      ar: 'حماية احترافية للملعب والسلة مخصصة للأندية والمنشآت، مع إمكانية إضافة الهوية بعرض سعر.',
    },
    category: 'equipment',
    subcategory: 'court-equipment',
    productType: 'Court Padding',
    price: 620,
    wholesalePrice: 560,
    wholesaleMin: 1,
    minimumOrder: 1,
    sizes: ['OS'],
    colors: [C.black, C.blue, C.red],
    image: '/images/catalog/equipment.svg',
    readyToShip: false,
    customizable: true,
    largeEquipment: true,
    quoteOnly: true,
  }),
  normalizeCatalogProduct({
    id: 's065',
    slug: 'electric-ball-pump-kit',
    sku: 'SHA-PMP-ELC',
    name: 'Electric Ball Pump Kit',
    description: {
      en: 'Electric pump kit with needles and pressure accessories.',
      ar: 'طقم مضخة كهربائية مع الإبر وملحقات قياس الضغط.',
    },
    category: 'equipment',
    subcategory: 'pumps-needles',
    productType: 'Pump Kit',
    price: 58,
    wholesalePrice: 42,
    wholesaleMin: 6,
    sizes: ['OS'],
    colors: [C.black],
    image: '/images/catalog/equipment.svg',
    readyToShip: true,
  }),
];

const subcategoryMap = {
  tops: 't-shirts',
  shorts: 'game-shorts',
  'fleece-sets': 'tracksuits',
  bags: 'bags',
  socks: 'socks',
  balls: 'indoor-outdoor',
  hats: 'headwear',
  towels: 'towels',
  'sleeves-and-armbands': 'sleeves',
  other: 'training-accessories',
};

export function normalizeLhaCatalogProduct(item: Record<string, unknown>): Record<string, unknown> {
  const price = roundStorePrice(item.price || 0);
  const quoteOnly = price <= 0;
  const ownerConfirmedStock = item.inventorySource === 'owner_confirmed_lha_color_stock';
  const inventoryTracking = ownerConfirmedStock || item.inventoryVerified === true;
  const comingSoon = ownerConfirmedStock ? false : item.comingSoon === true;
  const variants = (
    Array.isArray(item.variants) ? (item.variants as Array<Record<string, unknown>>) : []
  ).map((variant) => ({
    ...variant,
    stock: inventoryTracking ? Math.max(0, Number(variant.stock) || 0) : 0,
    active: variant.active !== false,
    inventoryTracking,
    inventoryVerified: inventoryTracking,
    availabilityState:
      inventoryTracking && Number(variant.stock) <= 0 ? 'out_of_stock' : 'in_stock',
    readyToShip: ownerConfirmedStock
      ? Number(variant.stock) > 0
      : Boolean(item.readyToShip && inventoryTracking && Number(variant.stock) > 0),
    unitPrice: price,
    wholesalePrice: price > 0 ? roundStorePriceDown(price * 0.82) || null : null,
  }));
  const stockByColor = ownerConfirmedStock
    ? ((item.stockByColor || {}) as Record<string, unknown>)
    : {};
  const pooledStock = Object.values(stockByColor).reduce(
    (sum: number, value) => sum + Math.max(0, Number(value) || 0),
    0,
  );
  const variantStock = inventoryTracking
    ? variants.reduce((sum: number, variant) => sum + Math.max(0, Number(variant.stock) || 0), 0)
    : 0;
  const stock = ownerConfirmedStock ? pooledStock : variantStock;
  const readyToShip = ownerConfirmedStock
    ? stock > 0
    : Boolean(item.readyToShip && inventoryTracking && stock > 0);
  const fallbackImage = item.image || '/images/catalog/apparel.svg';
  const status = comingSoon ? 'coming_soon' : item.available === false ? 'archived' : 'active';
  return {
    ...item,
    id: `lha-${item.id}`,
    legacySourceId: item.id,
    sku: item.sku,
    brand: 'LHA',
    collection: 'lha',
    storefronts: ['shop', 'lha'],
    category:
      item.category === 'accessories' && item.subcategory === 'balls'
        ? 'basketballs'
        : item.category,
    subcategory:
      (subcategoryMap as Record<string, string>)[String(item.subcategory || '')] ||
      item.subcategory,
    readyToShip,
    // A zero/unknown retail price is a quote workflow, never a $0 checkout.
    // Stock can still be truthfully visible/Ready-to-Ship while the customer
    // requests pricing, but direct retail/wholesale purchase stays fail-closed.
    retailAvailable: price > 0,
    wholesaleAvailable: price > 0 && roundStorePriceDown(price * 0.82) > 0,
    wholesaleMin: item.subcategory === 'balls' ? 6 : 10,
    wholesalePrice: price > 0 ? roundStorePriceDown(price * 0.82) : 0,
    minimumOrder: 1,
    customizable: false,
    madeInUSA: false,
    legacyLha: true,
    variants,
    stockByColor,
    stockPerColor: ownerConfirmedStock ? Number(item.stockPerColor || 5) : undefined,
    stock,
    price,
    inventoryTracking,
    inventoryVerified: inventoryTracking,
    inventorySource: ownerConfirmedStock
      ? 'owner_confirmed_lha_color_stock'
      : inventoryTracking
        ? 'verified_inventory'
        : 'supplier_order',
    inventoryLocation: readyToShip ? 'LY' : null,
    inventoryVerifiedAt: ownerConfirmedStock ? item.inventoryVerifiedAt || '2026-08-17' : null,
    deliveryProfile: readyToShip ? 'ready' : quoteOnly ? 'custom' : 'standard',
    status,
    available: ownerConfirmedStock ? true : item.available !== false && !comingSoon,
    comingSoon,
    quoteOnly,
    availability: comingSoon
      ? 'coming-soon'
      : inventoryTracking && stock <= 0
        ? 'sold-out'
        : 'in-stock',
    image: fallbackImage,
    socialImage: item.socialImage || fallbackImage,
    mediaStatus: item.image ? 'supplied' : 'placeholder',
    related: [],
    alt: {
      en: `${String((item.name as { en?: string }).en || '')} — LHA Official Store`,
      ar: `${String((item.name as { en?: string }).en || '')} — متجر LHA الرسمي`,
    },
  };
}

const lhaProducts = (sourceLhaProducts as Array<Record<string, unknown>>).map(
  normalizeLhaCatalogProduct,
);

const kobeGoatProducts = (sourceKobeGoatProducts as Array<Record<string, unknown>>).map(
  normalizeCatalogProduct,
);

const bagProducts = sourceBagProducts.map(normalizeCatalogProduct);

export const catalogProducts = [
  ...shababunaProducts,
  ...kobeGoatProducts,
  ...lhaProducts,
  ...bagProducts,
  ...moltenProducts.map(normalizeCatalogProduct),
  ...paddedProducts.map(normalizeCatalogProduct),
];
export const products = catalogProducts.filter(isProductVisible);
export const getProduct = (slug: string) => products.find((p) => p.slug === slug);
export const getProductById = (id: string) => products.find((p) => p.id === id);
export const featuredProducts = (catalog = products) =>
  catalog.filter((p) => p.featured && !p.legacyLha);
export const newArrivals = (catalog = products) =>
  catalog.filter((p) => p.newArrival && !p.legacyLha);
export const bestSellers = (catalog = products) =>
  catalog.filter((p) => p.bestSeller && !p.legacyLha);
export const readyToShipProducts = () => products.filter((p) => isReadyToShipEligible(p, 'LY'));
export const lhaStoreProducts = () =>
  products.filter(
    (p) => Array.isArray(p.storefronts) && (p.storefronts as string[]).includes('lha'),
  );
export const productsByCategory = (cat: string) =>
  cat === 'ready-to-ship' ? readyToShipProducts() : products.filter((p) => p.category === cat);
export const productsBySubcategory = (cat: string, sub: string) =>
  products.filter((p) => p.category === cat && p.subcategory === sub);
export const relatedProducts = (item: unknown, limit = 4) =>
  getRelatedProducts(
    item as import('../utils/relatedProducts').RelatedCandidate | null | undefined,
    products as unknown as import('../utils/relatedProducts').RelatedCandidate[],
    limit,
  );
export const isLowStock = (p: Record<string, unknown>) =>
  Boolean(p.inventoryTracking) &&
  p.inventoryVerified === true &&
  Number(p.stock) > 0 &&
  Number(p.stock) <= Number(p.lowStockThreshold || 0);
export const collectColors = (catalog = products) =>
  Array.from(
    new Map(
      catalog
        .flatMap((p) => (Array.isArray(p.colors) ? (p.colors as Array<{ key: string }>) : []))
        .map((c) => [c.key, c]),
    ).values(),
  );
export const collectSizes = (catalog = products) =>
  Array.from(
    new Set(catalog.flatMap((p) => (Array.isArray(p.sizes) ? (p.sizes as string[]) : []))),
  );
export const allColors = collectColors();
export const allSizes = collectSizes();
export const BRAND_PRIORITY = [
  'Nike',
  'Jordan',
  'adidas',
  'Under Armour',
  'Puma',
  'New Balance',
  'Li-Ning',
  'ANTA',
  'Peak',
  '361°',
  'Shababuna',
  'Molten',
  'Wilson',
  'Spalding',
  'LHA',
];
export function compareBrands(a: string, b: string): number {
  const ai = BRAND_PRIORITY.indexOf(a);
  const bi = BRAND_PRIORITY.indexOf(b);
  if (ai === -1 && bi === -1) return a.localeCompare(b);
  if (ai === -1) return 1;
  if (bi === -1) return -1;
  return ai - bi;
}
export const allBrands = Array.from(
  new Set(products.map((p) => String(p.brand || '')).filter(Boolean)),
).sort(compareBrands);
export const allProductTypes = Array.from(
  new Set(products.map((p) => p.productType).filter(Boolean)),
).sort();
