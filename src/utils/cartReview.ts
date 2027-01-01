import {
  getVariantPurchaseLimit,
  isVariantPurchasable,
  type ProductLike,
  type VariantLike,
} from '../utils/productEligibility.ts';
import type { CartItem } from '../context/CartContext';
import { getMaxInventoryPoolQuantity } from './inventoryPools.ts';

// Review the saved version without modifying it. A feed refresh, empty listing,
// or update from a second tab must never silently remove a line or raise its price.
export function reviewCart(
  state: CartItem[],
  products: Array<Record<string, unknown>>,
): CartItem[] {
  const byId = new Map(products.map((product) => [String(product.id), product]));
  const offers = state.map((item): CartItem => {
    if (item.type !== 'product') return item;
    const product = byId.get(item.id) as Record<string, unknown> | undefined;
    if (!product || product.legacyLha)
      return { ...item, unavailable: true, maxStock: 0, offer: null };
    const variants = Array.isArray(product.variants)
      ? (product.variants as Array<Record<string, unknown>>)
      : [];
    const variant = variants.find((entry) => entry.sku === item.sku);
    if (
      !variant ||
      ((product.revision || item.size !== undefined) && variant.size !== item.size) ||
      ((product.revision || item.color !== undefined) && variant.color !== item.color)
    )
      return { ...item, unavailable: true, maxStock: 0, offer: null };
    const selectedColor =
      (product.collection === 'compression' || product.collection === 'psd') &&
      Array.isArray(product.colors)
        ? product.colors.find((color) => color.key === variant.color)
        : undefined;
    const wholesale = item.purchaseMode === 'wholesale';
    const retailPrice = Number(variant.unitPrice ?? product.price);
    const wholesalePrice = Number(variant.wholesalePrice ?? product.wholesalePrice ?? 0);
    const price = wholesale && wholesalePrice > 0 ? wholesalePrice : retailPrice;
    const tracked = variant.inventoryTracking !== false;
    const preorder = variant.availabilityState === 'preorder';
    const purchasable =
      Number.isFinite(price) &&
      price > 0 &&
      (!wholesale || (product.wholesaleAvailable === true && wholesalePrice > 0)) &&
      isVariantPurchasable(product as ProductLike, variant as VariantLike);
    const maxStock = getVariantPurchaseLimit(variant as VariantLike);
    return {
      ...item,
      name: product.name as CartItem['name'],
      image: String(selectedColor?.image || product.image || item.image || ''),
      slug: String(product.slug || ''),
      href: `/products/${product.slug}${selectedColor ? '?color=' + encodeURIComponent(selectedColor.key) : ''}`,
      retailPrice,
      wholesalePrice: wholesalePrice > 0 ? wholesalePrice : null,
      minQuantity: wholesale
        ? Number(variant.wholesaleMin || product.wholesaleMin || product.minimumOrder || 1)
        : 1,
      maxStock,
      inventoryTracking: tracked,
      inventoryPoolKey: variant.inventoryPoolKey ? String(variant.inventoryPoolKey) : undefined,
      inventoryPoolStock: Number.isFinite(Number(variant.inventoryPoolStock))
        ? Number(variant.inventoryPoolStock)
        : undefined,
      readyToShip: Boolean(variant.readyToShip && tracked && maxStock > 0),
      reservationAvailable: preorder,
      deliveryProfile: wholesale
        ? 'custom'
        : preorder
          ? 'standard'
          : variant.readyToShip
            ? 'ready'
            : 'standard',

      unavailable: !purchasable,
      offer: purchasable
        ? {
            ...(product.revision ? { productRevision: Number(product.revision) } : {}),
            price,
            quantity: item.quantity,
            preorder,
          }
        : null,
    };
  });
  return offers.map((line, index) => {
    if (!line.offer || line.type !== 'product') return line;
    const minimum = line.minQuantity ?? 1;
    const maximum = getMaxInventoryPoolQuantity(offers, line, line.key);
    if (minimum > maximum) return { ...line, unavailable: true, offer: null };
    const quantity = Math.min(maximum, Math.max(minimum, line.quantity));
    const saved = state[index];
    if (!saved || saved.key !== line.key) return { ...line, unavailable: true, offer: null };
    const changed =
      Math.round(Number(line.price) * 100) !== Math.round(line.offer.price * 100) ||
      line.quantity !== quantity ||
      saved.productRevision !== line.offer.productRevision ||
      Boolean(saved.reservationAvailable) !== line.offer.preorder;
    return { ...line, unavailable: changed, offer: changed ? { ...line.offer, quantity } : null };
  });
}
