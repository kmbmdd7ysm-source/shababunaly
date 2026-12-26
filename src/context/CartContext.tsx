import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import { checkoutOwner, consumeReceipt, type Snapshot } from '../services/checkoutRecovery';
import { STORAGE_KEYS } from '../config.ts';
import { trackEvent } from '../utils/analytics.ts';
import { useAuth } from './AuthContext';
import { useCatalog } from './CatalogContext';
import { readScoped, writeScoped, createChannel, scopeKey } from '../services/sync/storage.ts';
import { cartRequiresPhysicalShipping, type FulfillmentItem } from '../utils/fulfillment.ts';
import { reviewCart } from '../utils/cartReview';
import { getMaxInventoryPoolQuantity } from '../utils/inventoryPools.ts';

export type CartItem = {
  lineId?: string | undefined;
  key: string;
  id: string;
  type: string;
  quantity: number;
  price?: number;
  maxStock?: number | null;
  minQuantity?: number;
  sku?: string;
  productRevision?: number | undefined;
  purchaseMode?: string;
  name?: unknown;
  image?: string;
  slug?: string;
  href?: string;
  retailPrice?: number;
  wholesalePrice?: number | null;
  inventoryTracking?: boolean;
  inventoryPoolKey?: string | undefined;
  inventoryPoolStock?: number | undefined;
  readyToShip?: boolean;
  reservationAvailable?: boolean;
  deliveryProfile?: string;
  unavailable?: boolean;
  offer?: {
    productRevision?: number | undefined;
    price: number;
    quantity: number;
    preorder: boolean;
  } | null;
  updatedAt?: string;
  [key: string]: unknown;
};

type CartAction =
  | { type: 'ADD'; item: CartItem }
  | { type: 'UPDATE_QTY'; key: string; quantity: number }
  | { type: 'REMOVE'; key: string }
  | { type: 'CLEAR' }
  | { type: 'REPLACE'; items: CartItem[] }
  | { type: 'ACCEPT_OFFER'; key: string; offer: NonNullable<CartItem['offer']> };

export type CartContextValue = {
  items: CartItem[];
  addItem: (item: CartItem, options?: { openDrawer?: boolean }) => void;
  acceptOffer: (item: CartItem) => void;
  updateQuantity: (key: string, quantity: number) => void;
  removeItem: (key: string) => void;
  clearCart: () => void;
  settleCheckout: (snapshot: Snapshot, number: string) => void;
  hydrated: boolean;
  replaceItems: (next: CartItem[]) => void;
  subtotal: number;
  count: number;
  hasPhysical: boolean;
  digitalOnly: boolean;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
};

const EMPTY_BAG: CartItem[] = [];
const CartContext = createContext<CartContextValue | null>(null);

function reducer(state: CartItem[], action: CartAction): CartItem[] {
  switch (action.type) {
    case 'ADD': {
      const item = action.item;
      const existing = state.find((i) => i.key === item.key);
      const limit = getMaxInventoryPoolQuantity(state, item, existing?.key);
      if (
        !existing &&
        item.type === 'product' &&
        limit < Math.max(1, Number(item.minQuantity || 1))
      ) {
        return state;
      }
      if (existing) {
        // A repeated Add cannot silently replace an older accepted publication.
        if (item.productRevision !== existing.productRevision) return state;
        return state.map((i) =>
          i.key !== item.key
            ? i
            : {
                ...i,
                ...item,
                lineId: i.lineId,
                quantity:
                  i.type === 'product'
                    ? Math.max(i.minQuantity ?? 1, Math.min(i.quantity + item.quantity, limit))
                    : 1,
                updatedAt: new Date().toISOString(),
              },
        );
      }
      return [
        ...state,
        {
          ...item,
          quantity:
            item.type === 'product'
              ? Math.max(item.minQuantity ?? 1, Math.min(item.quantity, limit))
              : 1,
          updatedAt: new Date().toISOString(),
        },
      ];
    }
    case 'ACCEPT_OFFER':
      return state.map((line) =>
        line.key === action.key
          ? {
              ...line,
              ...(action.offer.productRevision
                ? { productRevision: action.offer.productRevision }
                : {}),
              price: action.offer.price,
              quantity: action.offer.quantity,
              reservationAvailable: action.offer.preorder,
              updatedAt: new Date().toISOString(),
            }
          : line,
      );
    case 'UPDATE_QTY':
      return state.map((i) => {
        if (i.key !== action.key) return i;
        const limit = getMaxInventoryPoolQuantity(state, i, i.key);
        return {
          ...i,
          quantity: Math.max(i.minQuantity ?? 1, Math.min(action.quantity, limit)),
          updatedAt: new Date().toISOString(),
        };
      });
    case 'REMOVE':
      return state.filter((i) => i.key !== action.key);
    case 'CLEAR':
      return [];
    case 'REPLACE':
      return Array.isArray(action.items) ? action.items : state;
    default:
      return state;
  }
}
export function CartProvider({ children }: { children?: ReactNode }) {
  const auth = useAuth(),
    catalog = useCatalog(),
    scope = auth.user?.id || null;
  const [storedItems, dispatch] = useReducer(reducer, [] as CartItem[]),
    [drawerOpen, setDrawerOpen] = useState(false),
    [loadedScope, setLoadedScope] = useState<string | null>();
  // Hide all details synchronously, including totals, before a new session's effects run.
  const hydrationReady = !auth.loading && loadedScope === scope;
  const items = hydrationReady ? storedItems : EMPTY_BAG;
  const priorScope = useRef<string | null | symbol>(Symbol('initial'));
  const channel = useRef<ReturnType<typeof createChannel> | null>(null);
  // A delayed render of a channel message must never write the same snapshot
  // back over a later edit or a checkout that already settled in another tab.
  const storedSnapshots = useRef(new WeakSet<CartItem[]>());
  const ready = useRef(false);
  const hydrationVersion = useRef(0);
  useEffect(() => {
    const version = ++hydrationVersion.current;
    ready.current = false;
    setLoadedScope(undefined);
    setDrawerOpen(false);
    if (auth.loading) return undefined;
    const saved = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
    let initial = Array.isArray(saved) ? saved : [];
    // The first render is a read, not a cart edit. Assign missing identifiers
    // only if this is still the stored revision. Never persist a stale render.
    if (initial.some((line) => !line.lineId)) {
      const latest = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
      if (JSON.stringify(latest) === JSON.stringify(initial)) {
        initial = initial.map((line) =>
          line.lineId ? line : { ...line, lineId: crypto.randomUUID() },
        );
        writeScoped(STORAGE_KEYS.cart, scope, initial);
      } else {
        initial = Array.isArray(latest) ? latest : [];
      }
    }
    storedSnapshots.current.add(initial);
    dispatch({ type: 'REPLACE', items: initial });
    priorScope.current = scope;
    // Persistence effects from the scope-changing render run before this
    // microtask, so they cannot overwrite the newly selected scope with the
    // previous scope's cart. Only subsequent user edits are persisted.
    queueMicrotask(() => {
      if (hydrationVersion.current !== version) return;
      ready.current = true;
      setLoadedScope(scope);
    });
    return () => {
      ready.current = false;
    };
  }, [scope, auth.loading]);
  const reviewed = useMemo(
    () =>
      hydrationReady && catalog.status === 'ready' ? reviewCart(items, catalog.products) : items,
    [catalog.status, catalog.products, items, hydrationReady],
  );
  const acceptOffer = useCallback((item: CartItem) => {
    if (item.offer) dispatch({ type: 'ACCEPT_OFFER', key: item.key, offer: item.offer });
  }, []);
  useEffect(() => {
    channel.current?.close();
    const readLatest = () => {
      const latest = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
      if (Array.isArray(latest)) {
        storedSnapshots.current.add(latest);
        dispatch({ type: 'REPLACE', items: latest });
      }
    };
    // Use the cart write itself as well as the channel. A checkout tab can
    // leave before sending a notification. Always read the newest revision.
    const onStorage = (event: StorageEvent) => {
      if (event.key === scopeKey(STORAGE_KEYS.cart, scope)) readLatest();
    };
    window.addEventListener('storage', onStorage);
    channel.current = createChannel('shababuna-cart-channel', (msg) => {
      if (msg.type === 'cart' && msg.scope === checkoutOwner(scope)) readLatest();
    });
    return () => {
      window.removeEventListener('storage', onStorage);
      channel.current?.close();
    };
  }, [scope]);
  useEffect(() => {
    if (!hydrationReady || !ready.current) return;
    if (storedSnapshots.current.has(items)) return;
    if (JSON.stringify(readScoped(STORAGE_KEYS.cart, scope, [])) === JSON.stringify(items)) return;
    if (writeScoped(STORAGE_KEYS.cart, scope, items))
      channel.current?.post('cart', null, { scope: checkoutOwner(scope) });
  }, [items, scope, hydrationReady]);
  const settleCheckout = useCallback(
    (snapshot: Snapshot, number: string) => {
      if (!ready.current || priorScope.current !== scope || snapshot.owner !== checkoutOwner(scope))
        return;
      const latest = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
      if (!Array.isArray(latest)) return;
      const next = consumeReceipt(latest, checkoutOwner(scope), snapshot, number);
      if (next !== latest && writeScoped(STORAGE_KEYS.cart, scope, next)) {
        storedSnapshots.current.add(next);
        dispatch({ type: 'REPLACE', items: next });
        channel.current?.post('cart', null, { scope: checkoutOwner(scope) });
      }
    },
    [scope],
  );
  const addItem = useCallback(
      (item: CartItem, { openDrawer = true }: { openDrawer?: boolean } = {}) => {
        const publication = item.id.startsWith('cv-')
          ? catalog.products.find((p) => p.id === item.id)
          : undefined;
        dispatch({
          type: 'ADD',
          item: {
            ...item,
            ...(publication?.revision ? { productRevision: publication.revision } : {}),
            lineId: crypto.randomUUID(),
          },
        });
        trackEvent('add_to_cart', { item_id: item.id, item_type: item.type, value: item.price });
        if (openDrawer) setDrawerOpen(true);
      },
      [catalog.products],
    ),
    updateQuantity = useCallback(
      (key: string, quantity: number) => dispatch({ type: 'UPDATE_QTY', key, quantity }),
      [],
    ),
    removeItem = useCallback((key: string) => dispatch({ type: 'REMOVE', key }), []),
    clearCart = useCallback(() => dispatch({ type: 'CLEAR' }), []),
    replaceItems = useCallback(
      (next: CartItem[]) =>
        dispatch({
          type: 'REPLACE',
          items: next.map((line) => ({ ...line, lineId: line.lineId || crypto.randomUUID() })),
        }),
      [],
    );
  const subtotal = useMemo(
      () => items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 0), 0),
      [items],
    ),
    count = useMemo(() => items.reduce((s, i) => s + Number(i.quantity || 0), 0), [items]),
    hasPhysical = useMemo(() => cartRequiresPhysicalShipping(items as FulfillmentItem[]), [items]),
    digitalOnly = useMemo(
      () => items.length > 0 && !cartRequiresPhysicalShipping(items as FulfillmentItem[]),
      [items],
    );
  return (
    <CartContext.Provider
      value={useMemo<CartContextValue>(
        () => ({
          items: reviewed,
          acceptOffer,
          addItem,
          updateQuantity,
          removeItem,
          clearCart,
          settleCheckout,
          hydrated: hydrationReady,
          replaceItems,
          subtotal,
          count,
          hasPhysical,
          digitalOnly,
          drawerOpen: hydrationReady && drawerOpen,
          openDrawer: () => setDrawerOpen(true),
          closeDrawer: () => setDrawerOpen(false),
        }),
        [
          reviewed,
          acceptOffer,
          addItem,
          updateQuantity,
          removeItem,
          clearCart,
          settleCheckout,
          hydrationReady,
          replaceItems,
          subtotal,
          count,
          hasPhysical,
          digitalOnly,
          drawerOpen,
        ],
      )}
    >
      {children}
    </CartContext.Provider>
  );
}
export const useCart = (): CartContextValue => {
  const ctx = useContext(CartContext);
  if (!ctx) {
    return {
      items: [],
      acceptOffer: () => undefined,
      addItem: () => undefined,
      updateQuantity: () => undefined,
      removeItem: () => undefined,
      clearCart: () => undefined,
      settleCheckout: () => undefined,
      hydrated: false,
      replaceItems: () => undefined,
      subtotal: 0,
      count: 0,
      hasPhysical: false,
      digitalOnly: false,
      drawerOpen: false,
      openDrawer: () => undefined,
      closeDrawer: () => undefined,
    };
  }
  return ctx;
};
export const cartKey = (type: string, id: string, variant = ''): string =>
  `${type}:${id}:${variant}`;
