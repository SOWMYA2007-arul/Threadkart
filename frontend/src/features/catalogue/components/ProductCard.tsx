import { GitCompareArrows, ImageOff } from 'lucide-react';
import { Link } from 'react-router';
import type { ProductCard as Card } from '@threadkart/shared';
import { titleCase } from '@threadkart/shared';
import { toast } from '../../../components/ui/Toaster';
import { cn } from '../../../lib/cn';
import { formatINR, formatQty, perUnit, productPath } from '../../../lib/format';
import type { ProductLinkState } from '../api';
import { MAX_COMPARE, useCompareStore } from '../stores';
import { sizedImage } from '../../../lib/images';

export function ColourDots({ colours, max = 5 }: { colours: Card['colours']; max?: number }) {
  const shown = colours.filter((c) => c.hex).slice(0, max);
  const extra = colours.length - shown.length;
  return (
    <div className="flex items-center gap-1" aria-label={`${colours.length} colour${colours.length === 1 ? '' : 's'}: ${colours.map((c) => c.name).join(', ')}`}>
      {shown.map((c, i) => (
        <span key={i} title={c.name ?? undefined} className="size-3.5 rounded-full ring-1 ring-black/15" style={{ background: c.hex ?? undefined }} />
      ))}
      {extra > 0 && <span className="text-xs text-muted">+{extra}</span>}
    </div>
  );
}

export function ProductCard({ product: p, linkState }: { product: Card; linkState?: ProductLinkState }) {
  const inCompare = useCompareStore((s) => s.items.some((i) => i.id === p.id));
  const toggle = useCompareStore((s) => s.toggle);
  const outOfStock = p.available <= 0;
  const discount = p.mrpMax && p.mrpMax > p.priceMin ? Math.round((1 - p.priceMin / p.mrpMax) * 100) : 0;

  const onCompare = () => {
    const r = toggle({ id: p.id, name: p.name, image: p.image?.url ?? null });
    if (r === 'full') toast.info(`You can compare up to ${MAX_COMPARE} fabrics. Remove one first.`);
  };

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-white shadow-[var(--shadow-card)] transition-shadow hover:shadow-lg">
      <Link to={productPath(p)} state={linkState} className="relative block aspect-square overflow-hidden bg-cream-200">
        {p.image ? (
          <img src={sizedImage(p.image.url, 480)} alt={p.image.alt ?? p.name} loading="lazy" decoding="async" className={cn('size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]', outOfStock && 'opacity-60 grayscale-[40%]')} />
        ) : (
          <div className="flex size-full items-center justify-center text-muted"><ImageOff className="size-8" /></div>
        )}
        <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
          {outOfStock && <span className="rounded-full bg-ink/85 px-2 py-0.5 text-[11px] font-bold text-white">Out of stock</span>}
          {!outOfStock && p.lowStock && <span className="rounded-full bg-madder-600 px-2 py-0.5 text-[11px] font-bold text-white">Low stock</span>}
          {p.wholesale && <span className="rounded-full bg-neel-800/90 px-2 py-0.5 text-[11px] font-bold text-cream">Wholesale</span>}
        </div>
      </Link>
      <button
        type="button"
        onClick={onCompare}
        aria-pressed={inCompare}
        className={cn(
          'absolute top-2 right-2 flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold shadow-sm transition-colors',
          inCompare ? 'bg-neel-800 text-cream' : 'bg-white/90 text-ink hover:bg-white',
        )}
      >
        <GitCompareArrows className="size-3.5" /> {inCompare ? 'Added' : 'Compare'}
      </button>
      <div className="flex flex-1 flex-col gap-1.5 p-3.5">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">{titleCase(p.material)} · {p.category.name}</p>
        <h3 className="line-clamp-2 font-sans text-[15px] leading-snug font-semibold">
          <Link to={productPath(p)} state={linkState} className="hover:text-neel-800">{p.name}</Link>
        </h3>
        <p className="truncate text-xs text-muted">{p.seller.name}{p.seller.location ? ` · ${p.seller.location.split(',')[0]}` : ''}</p>
        <div className="mt-auto flex items-end justify-between gap-2 pt-1.5">
          <div>
            <p className="text-[17px] font-bold text-ink">
              {p.priceMax > p.priceMin && <span className="text-xs font-semibold text-muted">from </span>}
              {formatINR(p.priceMin)}
              <span className="text-xs font-semibold text-muted">{perUnit(p.priceUnit)}</span>
            </p>
            <p className="text-[11px] text-muted">
              {p.moqMin > 1 ? `Min ${formatQty(p.moqMin, p.priceUnit)}` : discount ? <span className="text-leaf-700">{discount}% off MRP</span> : p.hasTiers ? 'Bulk prices available' : ' '}
            </p>
          </div>
          <ColourDots colours={p.colours} />
        </div>
      </div>
    </article>
  );
}

export function ProductCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-white" aria-hidden="true">
      <div className="aspect-square animate-pulse bg-cream-200" />
      <div className="space-y-2 p-3.5">
        <div className="h-3 w-1/2 animate-pulse rounded bg-cream-200" />
        <div className="h-4 w-4/5 animate-pulse rounded bg-cream-200" />
        <div className="h-4 w-1/3 animate-pulse rounded bg-cream-200" />
      </div>
    </div>
  );
}

export function ProductGrid({ products, linkState, loading, skeletons = 8 }: { products?: Card[]; linkState?: ProductLinkState; loading?: boolean; skeletons?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
      {loading && !products ? Array.from({ length: skeletons }, (_, i) => <ProductCardSkeleton key={i} />) : products?.map((p) => <ProductCard key={p.id} product={p} linkState={linkState} />)}
    </div>
  );
}

/** Horizontal scroller used on Discover and the home page. */
export function ProductRail({ products, linkState }: { products: Card[]; linkState?: ProductLinkState }) {
  return (
    <div className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:px-6">
      {products.map((p) => (
        <div key={p.id} className="w-[46%] shrink-0 snap-start sm:w-[30%] lg:w-[22%] xl:w-[18%]">
          <ProductCard product={p} linkState={linkState} />
        </div>
      ))}
    </div>
  );
}

/** Placeholder with the same footprint as a titled ProductRail, so the page doesn't jump when it loads. */
export function ProductRailSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="mb-4 h-9 w-56 animate-pulse rounded-md bg-cream-200" />
      <div className="-mx-4 flex gap-4 overflow-hidden px-4 pb-3 sm:-mx-6 sm:px-6">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="w-[46%] shrink-0 sm:w-[30%] lg:w-[22%] xl:w-[18%]">
            <div className="aspect-square animate-pulse rounded-[var(--radius-card)] bg-cream-200" />
            <div className="mt-3 h-4 w-3/4 animate-pulse rounded bg-cream-200" />
            <div className="mt-2 h-4 w-1/2 animate-pulse rounded bg-cream-200" />
            <div className="mt-3 h-5 w-1/3 animate-pulse rounded bg-cream-200" />
          </div>
        ))}
      </div>
    </div>
  );
}
