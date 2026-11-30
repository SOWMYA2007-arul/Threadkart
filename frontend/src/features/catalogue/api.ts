import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  Attribution,
  ProductMatches,
  CategoryNode,
  CollectionSummary,
  DiscoverResponse,
  ProductDetail,
  ProductEventInput,
  ProductListResponse,
} from '@threadkart/shared';
import { api } from '../../lib/api';

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => api<{ categories: CategoryNode[] }>('/categories', { auth: false }).then((r) => r.categories),
    staleTime: 5 * 60_000,
  });
}

/** `search` is the URL query string (already validated server-side). */
export function useProducts(search: string) {
  return useQuery({
    queryKey: ['products', search],
    queryFn: ({ signal }) => api<ProductListResponse>(`/products?${search}`, { signal }),
    placeholderData: keepPreviousData, // keep showing old results while filters change
  });
}

export function useProduct(id: string | undefined) {
  return useQuery({
    queryKey: ['product', id],
    queryFn: () => api<{ product: ProductDetail }>(`/products/${id}`).then((r) => r.product),
    enabled: Boolean(id),
  });
}

export function useCompare(ids: string[]) {
  return useQuery({
    queryKey: ['compare', ids],
    queryFn: () => api<{ products: ProductDetail[] }>(`/products/compare?ids=${ids.join(',')}`).then((r) => r.products),
    enabled: ids.length > 0,
  });
}

export function useDiscover(exclude: string[]) {
  return useQuery({
    queryKey: ['discover', exclude],
    queryFn: () => api<DiscoverResponse>(`/discover${exclude.length ? `?exclude=${exclude.join(',')}` : ''}`),
    staleTime: 60_000,
  });
}

export function useCollection(slug: string | undefined) {
  return useQuery({
    queryKey: ['collection', slug],
    queryFn: () => api<{ collection: CollectionSummary }>(`/collections/${slug}`).then((r) => r.collection),
    enabled: Boolean(slug),
  });
}

/** Fire-and-forget analytics; never blocks or breaks the UI. */
export function trackProductEvent(e: Omit<ProductEventInput, 'source'> & { source?: ProductEventInput['source'] }) {
  api('/events/product', { method: 'POST', body: e }).catch(() => undefined);
}

/** Navigation state passed from listings to product pages for search attribution. */
export interface ProductLinkState {
  source?: ProductEventInput['source'];
  searchEventId?: number | null;
}

const ATTR_KEY = 'tk_attr';

/**
 * Remembers, for this tab only, which search led to a product, so an add-to-cart after signing in is still
 * attributed. Holds only product ids, a source and a search event number; cleared when the tab closes.
 */
export function rememberAttribution(productId: string, st: ProductLinkState) {
  if (!st.source || st.source === 'DIRECT') return;
  try {
    const all = JSON.parse(sessionStorage.getItem(ATTR_KEY) ?? '{}') as Record<string, Attribution>;
    all[productId] = { source: st.source, searchEventId: st.searchEventId ?? undefined };
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete all[k];
    sessionStorage.setItem(ATTR_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable: attribution is best-effort */
  }
}

export function attributionFor(productId: string): Attribution | undefined {
  try {
    return (JSON.parse(sessionStorage.getItem(ATTR_KEY) ?? '{}') as Record<string, Attribution>)[productId];
  } catch {
    return undefined;
  }
}

/** "Pairs well with" / "More like this". Never errors: sections hide when matching is unavailable. */
export function useProductMatches(id: string | undefined, colourHex: string | null | undefined) {
  return useQuery({
    queryKey: ['matches', id, colourHex ?? null],
    queryFn: ({ signal }) => api<ProductMatches>(`/products/${id}/matches${colourHex ? `?colour=${encodeURIComponent(colourHex)}` : ''}`, { signal }),
    enabled: Boolean(id),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}
