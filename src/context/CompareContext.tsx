import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { trackEvent } from '../utils/analytics.ts';
import { useAuth } from './AuthContext';
import { STORAGE_KEYS } from '../config.ts';
import { readScoped, writeScoped, createChannel } from '../services/sync/storage.ts';

export type CompareContextValue = {
  ids: string[];
  count: number;
  has: (id: string) => boolean;
  toggle: (id: string) => void;
  remove: (id: string) => void;
  clear: () => void;
  replace: (next: string[]) => void;
  max: number;
};

const CompareContext = createContext<CompareContextValue | null>(null);
const MAX = 4;
function normalizeSelection(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(raw.filter((id): id is string => typeof id === 'string' && !!id.trim())),
  ].slice(0, MAX);
}

export function CompareProvider({ children }: { children?: ReactNode }) {
  const auth = useAuth();
  const scope = auth.user?.id || null;
  const [selection, setSelection] = useState<{ owner: typeof scope; items: string[] } | null>(null);
  const ids = useMemo(
    () => (selection?.owner === scope ? selection.items : []),
    [scope, selection],
  );
  const setIds = useCallback(
    (change: (previous: string[]) => string[]) =>
      setSelection((previous) => ({
        owner: scope,
        items: change(previous?.owner === scope ? previous.items : []),
      })),
    [scope],
  );
  const channel = useRef<ReturnType<typeof createChannel> | null>(null);

  useEffect(() => {
    if (auth.loading) return;
    setSelection({
      owner: scope,
      items: normalizeSelection(readScoped(STORAGE_KEYS.compare, scope, [])),
    });
  }, [scope, auth.loading]);

  useEffect(() => {
    channel.current?.close();
    channel.current = createChannel('shababuna-compare-channel', (m) => {
      if (m.type === 'compare' && m.scope === (scope || 'guest'))
        setSelection({
          owner: scope,
          items: normalizeSelection(readScoped(STORAGE_KEYS.compare, scope, [])),
        });
    });
    return () => channel.current?.close();
  }, [scope]);

  useEffect(() => {
    if (auth.loading || selection?.owner !== scope) return;
    if (JSON.stringify(readScoped(STORAGE_KEYS.compare, scope, [])) === JSON.stringify(ids)) return;
    if (writeScoped(STORAGE_KEYS.compare, scope, ids))
      channel.current?.post('compare', null, { scope: scope || 'guest', version: Date.now() });
  }, [auth.loading, ids, scope, selection]);

  const toggle = useCallback(
    (id: string) => {
      setIds((s) => {
        const has = s.includes(id);
        const next = has ? s.filter((x) => x !== id) : s.length < MAX ? [...s, id] : s;
        trackEvent(has ? 'comparison_remove' : 'comparison_add', { item_id: id });
        return next;
      });
    },
    [setIds],
  );
  const remove = useCallback((id: string) => setIds((s) => s.filter((x) => x !== id)), [setIds]);
  const clear = useCallback(() => setIds(() => []), [setIds]);
  const replace = useCallback((next: string[]) => setIds(() => normalizeSelection(next)), [setIds]);

  const value = useMemo<CompareContextValue>(
    () => ({
      ids,
      count: ids.length,
      has: (id: string) => ids.includes(id),
      toggle,
      remove,
      clear,
      replace,
      max: MAX,
    }),
    [ids, toggle, remove, clear, replace],
  );

  return <CompareContext.Provider value={value}>{children}</CompareContext.Provider>;
}

export const useCompare = (): CompareContextValue => {
  const ctx = useContext(CompareContext);
  if (!ctx) {
    return {
      ids: [],
      count: 0,
      has: () => false,
      toggle: () => undefined,
      remove: () => undefined,
      clear: () => undefined,
      replace: () => undefined,
      max: MAX,
    };
  }
  return ctx;
};
