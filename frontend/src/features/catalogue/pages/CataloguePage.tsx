/**
 * Handles both /search?q=... and /c/:slug (category). All filter state is in the URL,
 * so results are shareable, survive reloads, and the back button works.
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, SearchX, SlidersHorizontal, X } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { SORTS, type SortKey } from '@threadkart/shared';
import { Button, ButtonLink } from '../../../components/ui/Button';
import { Alert, EmptyState } from '../../../components/ui/Feedback';
import { ApiError } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { NotFoundPage } from '../../../pages/StatusPages';
import { useCategories, useProducts } from '../api';
import { ActiveFilters, FilterPanel } from '../components/Filters';
import { ProductGrid } from '../components/ProductCard';
import { rememberCategory } from '../stores';

const SORT_LABEL: Record<SortKey, string> = {
  relevance: 'Best match',
  popular: 'Popular',
  newest: 'Newest',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
};
const CLEAR_KEYS = ['material', 'colour', 'anyColour', 'pattern', 'seller', 'usage', 'occasion', 'priceMin', 'priceMax', 'gsmMin', 'gsmMax', 'widthMin', 'widthMax', 'inStock', 'channel', 'moqMax'];

/** "RED" -> "red"; ["RED", "GOLD"] -> "red or gold". */
const colourWords = (cs: string[]) => cs.map((c) => c.toLowerCase()).join(' or ');

export function CataloguePage() {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const q = params.get('q') ?? '';
  const { data: categories } = useCategories();

  const apiSearch = useMemo(() => {
    const s = new URLSearchParams(params);
    if (slug) s.set('category', slug);
    if (!s.get('pageSize')) s.set('pageSize', '24');
    return s.toString();
  }, [params, slug]);
  const { data, isPending, isFetching, error } = useProducts(apiSearch);

  // Remember the top-level category for Discover's "explore something different" spotlight.
  useEffect(() => {
    if (!slug || !categories) return;
    const top = categories.find((c) => c.slug === slug || c.children.some((ch) => ch.slug === slug));
    if (top) rememberCategory(top.slug);
  }, [slug, categories]);

  useEffect(() => {
    document.title = `${q ? `“${q}”` : data?.category?.name ?? 'All products'} · ThreadKart`;
  }, [q, data?.category?.name]);

  const update = (entries: Record<string, string | undefined>, resetPage = true) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(entries)) {
      if (v === undefined || v === '') next.delete(k);
      else next.set(k, v);
    }
    if (resetPage) next.delete('page');
    setParams(next, { replace: false });
  };
  const setParam = (k: string, v: string | undefined) => update({ [k]: v });
  const removeChip = (key: string, value?: string) => {
    if (key === 'price') return update({ priceMin: undefined, priceMax: undefined });
    if (key === 'gsm') return update({ gsmMin: undefined, gsmMax: undefined });
    if (key === 'width') return update({ widthMin: undefined, widthMax: undefined });
    if (value) {
      const rest = (params.get(key) ?? '').split(',').filter((v) => v && v !== value);
      return update({ [key]: rest.length ? rest.join(',') : undefined });
    }
    update({ [key]: undefined });
  };
  const clearAll = () => update(Object.fromEntries(CLEAR_KEYS.map((k) => [k, undefined])));

  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;

  const page = data?.page ?? 1;
  const sort = (params.get('sort') as SortKey | null) ?? (q ? 'relevance' : 'popular');
  const title = q ? `Results for “${q}”` : data?.category?.name ?? (slug ? '' : 'All products');
  const currentCat = categories?.find((c) => c.slug === slug || c.children.some((ch) => ch.slug === slug));
  const linkState = { source: q ? ('SEARCH' as const) : slug ? ('CATEGORY' as const) : ('DIRECT' as const), searchEventId: data?.searchEventId ?? null };

  const filters = <FilterPanel params={params} facets={data?.facets} setParam={setParam} setMany={(e) => update(e)} />;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      {data?.category && (
        <nav aria-label="Breadcrumb" className="mb-2 text-sm text-muted">
          <Link to="/" className="hover:text-ink">Home</Link>
          {data.category.breadcrumb.map((b) => (
            <span key={b.slug}> / <Link to={`/c/${b.slug}`} className="hover:text-ink">{b.name}</Link></span>
          ))}
        </nav>
      )}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold sm:text-4xl">{title}</h1>
          {data?.category?.description && <p className="mt-1 max-w-2xl text-muted">{data.category.description}</p>}
          {data && <p className="mt-1 text-sm text-muted" aria-live="polite">{data.total.toLocaleString('en-IN')} product{data.total === 1 ? '' : 's'}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" className="lg:hidden" icon={<SlidersHorizontal className="size-4" />} onClick={() => setDrawerOpen(true)}>Filters</Button>
          <label className="flex items-center gap-2 text-sm">
            <span className="hidden text-muted sm:inline">Sort by</span>
            <select value={sort} onChange={(e) => update({ sort: e.target.value })} className="h-9 rounded-lg border border-line bg-white px-2.5 text-sm font-semibold focus:border-neel-400 focus:outline-none">
              {SORTS.filter((s) => s !== 'relevance' || q).map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
            </select>
          </label>
        </div>
      </header>

      {currentCat && currentCat.children.length > 0 && (
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
          <Link to={`/c/${currentCat.slug}`} className={cn('shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-semibold', slug === currentCat.slug ? 'border-neel-800 bg-neel-800 text-cream' : 'border-line bg-white hover:border-neel-200')}>All {currentCat.name}</Link>
          {currentCat.children.map((ch) => (
            <Link key={ch.slug} to={`/c/${ch.slug}`} className={cn('shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-semibold', slug === ch.slug ? 'border-neel-800 bg-neel-800 text-cream' : 'border-line bg-white hover:border-neel-200')}>
              {ch.name} <span className="font-normal opacity-70">{ch.productCount}</span>
            </Link>
          ))}
        </div>
      )}

      <div className="mt-6 grid gap-8 lg:grid-cols-[15rem_1fr]">
        <aside className="hidden lg:block" aria-label="Filters">{filters}</aside>

        <section aria-busy={isFetching} className={cn('min-w-0 space-y-4 transition-opacity', isFetching && !isPending && 'opacity-60')}>
          <ActiveFilters params={params} facets={data?.facets} onRemove={removeChip} onClear={clearAll} />
          {data?.matchMode === 'fuzzy' && <Alert tone="info">No exact matches for “{q}”. Showing products with similar spelling.</Alert>}
          {data?.matchMode === 'any' && <Alert tone="info">Nothing matched every word of “{q}”. Showing products that match some of them.</Alert>}
          {data?.colourFilter && !data.colourFilter.relaxed && (
            <p className="text-sm text-muted">
              Showing only {colourWords(data.colourFilter.colours)} products, because your search names {data.colourFilter.colours.length === 1 ? 'that colour' : 'those colours'}.{' '}
              <button type="button" className="font-medium text-neel-800 underline" onClick={() => setParam('anyColour', 'true')}>Show all colours</button>
            </p>
          )}
          {data?.colourFilter?.relaxed && (
            <Alert tone="info">Nothing here comes in {colourWords(data.colourFilter.colours)} yet, so products in all colours are shown.</Alert>
          )}
          {Boolean(data?.visualMatches) && (
            <p className="text-xs text-muted">
              Includes {data!.visualMatches} {data!.visualMatches === 1 ? 'product' : 'products'} whose photos look like “{q}”.
            </p>
          )}
          {error && !(error instanceof ApiError && error.status === 404) && <Alert tone="error">{(error as Error).message}</Alert>}

          {data && data.total === 0 ? (
            <EmptyState
              icon={<SearchX className="size-6" />}
              title={q ? `Nothing found for “${q}”` : 'No products match these filters'}
              action={CLEAR_KEYS.some((k) => params.has(k)) ? <Button onClick={clearAll}>Clear filters</Button> : <ButtonLink to="/collections" variant="secondary">Explore collections</ButtonLink>}
            >
              {q ? 'We’ve noted the request. Sellers see what shoppers can’t find, so it may appear soon. Try a broader word like “saree”, “kurti” or “cotton”.' : 'Try removing a filter or widening the price range.'}
            </EmptyState>
          ) : (
            <ProductGrid products={data?.items} loading={isPending} linkState={linkState} skeletons={12} />
          )}

          {data && data.pageCount > 1 && (
            <nav aria-label="Pagination" className="flex items-center justify-center gap-2 pt-4">
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => update({ page: String(page - 1) }, false)} icon={<ChevronLeft className="size-4" />}>Previous</Button>
              <span className="px-3 text-sm text-muted">Page {page} of {data.pageCount}</span>
              <Button variant="secondary" size="sm" disabled={page >= data.pageCount} onClick={() => update({ page: String(page + 1) }, false)}>Next <ChevronRight className="size-4" /></Button>
            </nav>
          )}
        </section>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Filters">
          <button className="absolute inset-0 bg-ink/40" onClick={() => setDrawerOpen(false)} aria-label="Close filters" />
          <div className="absolute inset-y-0 right-0 flex w-[88%] max-w-sm flex-col bg-cream shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="font-sans text-lg font-bold">Filters</h2>
              <button onClick={() => setDrawerOpen(false)} aria-label="Close filters"><X className="size-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5">{filters}</div>
            <div className="border-t border-line p-4">
              <Button className="w-full" onClick={() => setDrawerOpen(false)}>Show {data?.total ?? ''} products</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
