import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Camera, Crop, ImageUp, Info, RotateCcw, ShieldCheck, Sparkles } from 'lucide-react';
import type { ImageSearchResponse } from '@threadkart/shared';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Alert, Card, EmptyState } from '../../components/ui/Feedback';
import { toast } from '../../components/ui/Toaster';
import { ApiError, apiUpload, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useCategories } from '../catalogue/api';
import { ProductCard, ProductCardSkeleton } from '../catalogue/components/ProductCard';
import { prepareImage, type CropBox } from './prepare';
import { describeText } from './text-summary';

const FULL: CropBox = { x: 0, y: 0, w: 1, h: 1 };
const familyLabel = (f: string) => f.charAt(0) + f.slice(1).toLowerCase();

export function ImageSearchPage() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [crop, setCrop] = useState<CropBox>(FULL);
  const [dragOver, setDragOver] = useState(false);
  const [visible, setVisible] = useState(12);
  const [filters, setFilters] = useState({ category: '', inStock: false, maxPrice: '' });
  // Option 2B: words that change what the photo finds ("in blue", "with stripes", "not black").
  const [words, setWords] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const { data: status } = useQuery({ queryKey: ['image-search-status'], queryFn: () => api<{ available: boolean; degraded?: boolean }>('/ai/image-search/status', { auth: false }), staleTime: 60_000 });

  useEffect(() => {
    document.title = 'Search with a photo · ThreadKart';
  }, []);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const search = useMutation({
    mutationFn: async ({ f, box, text = '' }: { f: File; box: CropBox; text?: string }) => {
      const blob = await prepareImage(f, box);
      const fd = new FormData();
      fd.append('file', blob, 'photo.jpg');
      if (text.trim()) fd.append('text', text.trim());
      return apiUpload<ImageSearchResponse>('/ai/image-search', fd);
    },
  });
  const searchAgain = () => file && search.mutate({ f: file, box: crop, text: words });
  // Nothing to search again until the crop or the words change (a failed search can always be retried).
  const unchanged = search.isSuccess && search.variables?.box === crop && (search.variables.text ?? '').trim() === words.trim();

  const choose = useCallback(
    (f: File | undefined | null) => {
      if (!f) return;
      if (!f.type.startsWith('image/')) {
        search.reset();
        setFile(null);
        setPreview(null);
        toast.error('Choose a photo (JPG, PNG, WebP or HEIC).');
        return;
      }
      setFile(f);
      setPreview(URL.createObjectURL(f));
      setCrop(FULL);
      setVisible(12);
      setWords('');
      search.mutate({ f, box: FULL });
    },
    [search],
  );

  // Paste a screenshot / copied image anywhere on the page.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      if (item) choose(item.getAsFile());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [choose]);

  const { data: categories } = useCategories();
  const subtree = useMemo(() => {
    const root = categories?.find((c) => c.slug === filters.category);
    return root ? new Set([root.slug, ...root.children.map((c) => c.slug)]) : null;
  }, [categories, filters.category]);

  const data = search.data;
  const results = useMemo(() => {
    if (!data) return [];
    const max = Number(filters.maxPrice) || Infinity;
    return data.results.filter((r) => (!subtree || subtree.has(r.product.category.slug)) && (!filters.inStock || r.product.available > 0) && r.product.priceMin <= max);
  }, [data, subtree, filters]);
  // Re-ranking (2C) can put a slightly lower raw score first, so the bar is relative to the highest score shown.
  const best = data?.results.length ? Math.max(...data.results.map((r) => r.score)) : 1;
  const unavailable = status?.available === false || (search.error instanceof ApiError && search.error.code === 'AI_UNAVAILABLE');

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <header className="max-w-3xl">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-madder-700"><Sparkles className="size-4" /> AI photo search</p>
        <h1 className="mt-1 text-3xl font-semibold sm:text-4xl">Find clothes or fabric from a photo</h1>
        <p className="mt-2 text-muted">Upload a saree, kurti or dress you love, a screenshot from Instagram, or a close-up of a fabric. We find products with a similar style, colour and pattern that are in stock now.</p>
      </header>

      <div className="mt-8 grid gap-8 lg:grid-cols-[22rem_1fr]">
        {/* ------------------------------------------------ query panel */}
        <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          {!preview ? (
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); choose(e.dataTransfer.files[0]); }}
              className={cn('flex flex-col items-center rounded-2xl border-2 border-dashed bg-white px-6 py-10 text-center transition-colors', dragOver ? 'border-neel-400 bg-neel-50' : 'border-line')}
            >
              <span className="flex size-14 items-center justify-center rounded-2xl bg-neel-50 text-neel-800"><ImageUp className="size-7" /></span>
              <p className="mt-4 font-semibold">Drop a photo here</p>
              <p className="mt-1 text-sm text-muted">or paste one with Ctrl+V</p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button onClick={() => inputRef.current?.click()} disabled={unavailable}>Choose photo</Button>
                <Button variant="secondary" className="sm:hidden" onClick={() => cameraRef.current?.click()} disabled={unavailable}><Camera className="size-4" /> Camera</Button>
              </div>
            </div>
          ) : (
            <Card className="overflow-hidden">
              <CropArea src={preview} crop={crop} onChange={setCrop} />
              <div className="space-y-3 p-4">
                <p className="flex items-start gap-2 text-sm text-muted"><Crop className="mt-0.5 size-4 shrink-0" /> Drag on the photo to focus on just the outfit or fabric, then search again.</p>
                <form onSubmit={(e) => { e.preventDefault(); if (!unchanged) searchAgain(); }}>
                  <label htmlFor="photo-words" className="text-sm font-medium">Change something <span className="font-normal text-muted">(optional)</span></label>
                  <input
                    id="photo-words"
                    value={words}
                    maxLength={200}
                    onChange={(e) => setWords(e.target.value)}
                    placeholder="e.g. in blue, with stripes, not black"
                    className="mt-1 h-10 w-full rounded-lg border border-line bg-white px-3 text-sm"
                  />
                </form>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={searchAgain} loading={search.isPending} disabled={unchanged}>Search again</Button>
                  {crop !== FULL && <Button size="sm" variant="ghost" onClick={() => setCrop(FULL)}><RotateCcw className="size-4" /> Whole photo</Button>}
                  <Button size="sm" variant="secondary" onClick={() => inputRef.current?.click()}>New photo</Button>
                </div>
              </div>
            </Card>
          )}
          <input ref={inputRef} type="file" accept="image/*" className="sr-only" aria-label="Choose a photo" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />

          {data && data.queryColours.length > 0 && (
            <Card className="p-4">
              <h2 className="text-sm font-bold">Colours we see</h2>
              <ul className="mt-3 space-y-2">
                {data.queryColours.map((c) => (
                  <li key={c.hex}>
                    <Link to={`/search?colour=${c.family}`} className="group flex items-center gap-3 text-sm" title={`Browse all ${familyLabel(c.family).toLowerCase()} products`}>
                      <span className="size-7 shrink-0 rounded-md border border-line" style={{ background: c.hex }} />
                      <span className="flex-1 font-medium group-hover:text-neel-800 group-hover:underline">{familyLabel(c.family)}</span>
                      <span className="text-xs text-muted tabular-nums">{Math.round(c.share * 100)}%</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="space-y-2 p-4 text-sm text-muted">
            <p className="font-semibold text-ink">Tips for better matches</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Fill the frame with the outfit or fabric, in daylight.</li>
              <li>Avoid strong shadows and coloured lighting.</li>
              <li>For prints, include at least one full motif.</li>
            </ul>
            <p className="flex items-start gap-1.5 pt-1 text-xs"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-leaf-600" /> Your photo is used only for this search. It is resized on your device, location data is removed, and we don’t store it.</p>
          </Card>
        </aside>

        {/* ------------------------------------------------ results */}
        <section aria-live="polite" aria-busy={search.isPending}>
          {unavailable && (
            <Alert tone="warning" title="Photo search is resting right now" action={<ButtonLink to="/search" size="sm" variant="secondary">Browse the shop</ButtonLink>}>
              Our matching service isn’t reachable. You can still search by text or filter by colour.
            </Alert>
          )}
          {search.error && !unavailable && <Alert tone="error">{(search.error as Error).message}</Alert>}
          {(status?.degraded || data?.degraded) && !unavailable && (
            <Alert tone="info" className="mb-4">Using basic colour-and-texture matching at the moment. Results may be less precise than usual.</Alert>
          )}

          {!data && !search.isPending && !search.error && !unavailable && (
            <Card><EmptyState icon={<Camera className="size-6" />} title="Your matches will appear here">Upload a photo to start: a whole outfit or a close-up of the fabric both work.</EmptyState></Card>
          )}

          {search.isPending && (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <ProductCardSkeleton key={i} />)}</div>
          )}

          {data && !search.isPending && (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <p className="mr-auto text-sm text-muted"><span className="font-semibold text-ink">{results.length}</span> similar product{results.length === 1 ? '' : 's'}</p>
                <select aria-label="Category" value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value })} className="h-9 rounded-lg border border-line bg-white px-2 text-sm">
                  <option value="">All categories</option>
                  {categories?.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
                </select>
                <label className="flex items-center gap-1.5 text-sm">Max ₹
                  <input aria-label="Maximum price" type="number" min={0} value={filters.maxPrice} onChange={(e) => setFilters({ ...filters, maxPrice: e.target.value })} className="h-9 w-24 rounded-lg border border-line bg-white px-2 tabular-nums" placeholder="Any" />
                </label>
                <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={filters.inStock} onChange={(e) => setFilters({ ...filters, inStock: e.target.checked })} className="size-4 accent-neel-800" /> In stock</label>
              </div>

              {data.fallback && (
                <Alert tone="info" className="mb-4" title={data.fallback.reason === 'INDEXING' ? 'Photo search is still learning the catalogue' : 'No close photo match yet'}>
                  {data.fallback.reason === 'INDEXING'
                    ? `${data.index.indexed} of ${data.index.total} product photos are ready to match. Meanwhile, here are popular products in your photo’s colours. Try again in a minute.`
                    : 'Here are popular products in your photo’s colours instead. Cropping to just the outfit or fabric often helps.'}
                </Alert>
              )}
              {data.text?.colourRelaxed && (
                <Alert tone="info" className="mb-4">Nothing similar comes in {data.text.colours.map(familyLabel).join(' or ').toLowerCase()} yet, so these are the closest looks in any colour.</Alert>
              )}
              {describeText(data.text) && <p className="mb-3 text-sm text-muted">{describeText(data.text)}</p>}
              {data.lowConfidence && !data.fallback && results.length > 0 && (
                <Alert tone="warning" className="mb-4">We couldn’t find a close match. These are the nearest products we have; try cropping to just the outfit or fabric.</Alert>
              )}

              {results.length === 0 ? (
                <Card><EmptyState icon={<Info className="size-6" />} title="No matches with these filters">Clear a filter, or try a text search.</EmptyState></Card>
              ) : (
                <ul className="grid grid-cols-2 gap-4 md:grid-cols-3">
                  {results.slice(0, visible).map((r, i) => (
                    <li key={r.product.id} className="flex flex-col">
                      <ProductCard product={{ ...r.product, image: r.matchedImage ? { url: r.matchedImage, alt: r.product.name } : r.product.image }} linkState={{ source: 'IMAGE_SEARCH', searchEventId: data.searchEventId }} />
                      {!data.fallback && <MatchMeter score={r.score} best={best} first={i === 0 && !data.lowConfidence} />}
                      {!data.fallback && r.reasons && r.reasons.length > 0 && (
                        <p className="mt-1 flex flex-wrap gap-1 px-1">
                          {r.reasons.map((why) => <span key={why} className="rounded-full bg-neel-50 px-2 py-0.5 text-xs text-neel-800">{why}</span>)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {results.length > visible && (
                <div className="mt-6 text-center"><Button variant="secondary" onClick={() => setVisible((v) => v + 12)}>Show more ({results.length - visible})</Button></div>
              )}
              <p className="mt-6 text-xs text-muted">Matched in {data.tookMs} ms against {data.index.indexed.toLocaleString('en-IN')} product photos. Similarity is relative to the best result for this photo.</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function MatchMeter({ score, best, first }: { score: number; best: number; first: boolean }) {
  // Raw cosine values aren't meaningful to shoppers (and differ by model), so show strength relative to the best hit.
  const rel = best > 0 ? Math.max(0, Math.min(1, score / best)) : 0;
  const label = first ? 'Closest match' : rel > 0.97 ? 'Very similar' : rel > 0.9 ? 'Similar' : 'Related';
  return (
    <div className="mt-1.5 flex items-center gap-2 px-1 text-xs text-muted" title={`Similarity ${score.toFixed(3)}`}>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-cream-200"><span className="block h-full rounded-full bg-neel-600" style={{ width: `${Math.round(rel * 100)}%` }} /></span>
      <span className={first ? 'font-semibold text-neel-800' : ''}>{label}</span>
    </div>
  );
}

/** Pointer-drawn crop rectangle over the preview (fractions of the image). */
function CropArea({ src, crop, onChange }: { src: string; crop: CropBox; onChange: (c: CropBox) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const pos = (e: ReactPointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const isFull = crop.w === 1 && crop.h === 1;
  return (
    <div className="flex justify-center bg-ink">
    <div
      ref={ref}
      className="relative inline-block touch-none select-none"
      onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); start.current = pos(e); }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const p = pos(e);
        const s = start.current;
        const box = { x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) };
        if (box.w > 0.08 && box.h > 0.08) onChange(box);
      }}
      onPointerUp={() => { start.current = null; }}
    >
      <img src={src} alt="Your photo" className="block max-h-96 max-w-full" draggable={false} />
      {!isFull && (
        <div className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_9999px_rgb(0_0_0/0.45)]" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }} />
      )}
    </div>
    </div>
  );
}

