import { useEffect, useMemo } from 'react';
import { ArrowRight, Clock, Compass, GitCompareArrows, Sparkles, TrendingUp, X } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { titleCase, type ProductDetail } from '@threadkart/shared';
import { ButtonLink } from '../../../components/ui/Button';
import { Alert, Badge, EmptyState } from '../../../components/ui/Feedback';
import { PageLoader } from '../../../components/ui/Spinner';
import { ApiError } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { formatINR, formatQty, perUnit, productPath } from '../../../lib/format';
import { useCollection, useCompare, useDiscover } from '../api';
import { FibreBar, GsmScale, widthsOf } from '../components/FabricPassport';
import { MetreCalculator } from '../components/MetreCalculator';
import { ProductGrid, ProductRail } from '../components/ProductCard';
import { recentCategories, useCompareStore } from '../stores';
import { sizedImage } from '../../../lib/images';

const KIND_LABEL = { FESTIVAL: 'Festival edit', SEASONAL: 'Seasonal', CURATED: 'Curated', NEW_ARRIVALS: 'New', TRENDING: 'Trending', CATEGORY_SPOTLIGHT: 'Spotlight' } as const;
const DISCOVER_STATE = { source: 'DISCOVER' as const };

function RailHeader({ icon: Icon, title, subtitle, to }: { icon: typeof Sparkles; title: string; subtitle?: React.ReactNode; to?: string }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-2xl font-semibold sm:text-3xl"><Icon className="size-6 text-madder-600" aria-hidden="true" /> {title}</h2>
        {subtitle && <div className="mt-1 text-sm text-muted">{subtitle}</div>}
      </div>
      {to && <Link to={to} className="shrink-0 text-sm font-semibold text-neel-800 hover:underline">See all →</Link>}
    </div>
  );
}

const daysLeft = (iso: string | null) => (iso ? Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000)) : null);

export function DiscoverPage() {
  const exclude = useMemo(() => recentCategories(), []);
  const { data, isPending, error } = useDiscover(exclude);
  useEffect(() => {
    document.title = 'Discover new collections · ThreadKart';
  }, []);

  return (
    <div>
      <section className="weave bg-neel-800 text-cream">
        <div className="mx-auto max-w-7xl px-6 py-12 sm:py-16">
          <p className="text-sm font-bold tracking-wider text-haldi-400 uppercase">Discover</p>
          <h1 className="mt-2 max-w-2xl text-4xl font-semibold sm:text-5xl">Wander off your usual aisle.</h1>
          <p className="mt-3 max-w-xl text-cream/80">New arrivals, festival and seasonal edits, and categories you might not normally browse. The same for everyone, never based on your history.</p>
        </div>
        <div className="selvedge h-1.5" aria-hidden="true" />
      </section>

      <div className="mx-auto max-w-7xl space-y-14 px-4 py-10 sm:px-6">
        {isPending && <PageLoader label="Gathering collections" />}
        {error && <Alert tone="error">{(error as Error).message}</Alert>}
        {data && (
          <>
            {data.collections.map((c) => (
              <section key={c.slug}>
                <RailHeader
                  icon={Sparkles}
                  title={c.name}
                  to={`/collections/${c.slug}`}
                  subtitle={
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge tone={c.kind === 'FESTIVAL' ? 'madder' : c.kind === 'SEASONAL' ? 'haldi' : 'neel'}>{KIND_LABEL[c.kind]}</Badge>
                      {c.description}
                      {daysLeft(c.endsAt) !== null && daysLeft(c.endsAt)! <= 45 && <span className="flex items-center gap-1 text-xs"><Clock className="size-3.5" /> {daysLeft(c.endsAt)} days left</span>}
                    </span>
                  }
                />
                <ProductRail products={c.products} linkState={DISCOVER_STATE} />
              </section>
            ))}
            {data.newArrivals.length > 0 && (
              <section>
                <RailHeader icon={Sparkles} title="New on the loom" subtitle="Listed in the last 30 days, a few from every category" to="/search?sort=newest" />
                <ProductRail products={data.newArrivals} linkState={DISCOVER_STATE} />
              </section>
            )}
            {data.spotlight && (
              <section className="rounded-3xl bg-white p-5 ring-1 ring-line sm:p-8">
                <RailHeader icon={Compass} title={`Something different: ${data.spotlight.category.name}`} subtitle={data.spotlight.category.description} to={`/c/${data.spotlight.category.slug}`} />
                <ProductRail products={data.spotlight.products} linkState={DISCOVER_STATE} />
              </section>
            )}
            {data.trending.length > 0 && (
              <section>
                <RailHeader
                  icon={TrendingUp}
                  title="Trending this week"
                  subtitle={data.trendingIsReal ? 'Most viewed and saved across ThreadKart' : 'Based on sample activity data in this demo store'}
                  to="/search?sort=popular"
                />
                <ProductRail products={data.trending} linkState={DISCOVER_STATE} />
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function CollectionPage() {
  const { slug } = useParams();
  const { data, isPending, error } = useCollection(slug);
  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState icon={<Clock className="size-6" />} title="This collection isn’t available right now" action={<ButtonLink to="/collections">See current collections</ButtonLink>}>Seasonal and festival edits only appear during their season.</EmptyState>;
  }
  if (error || !data) return <div className="mx-auto max-w-3xl p-6"><Alert tone="error">{(error as Error)?.message}</Alert></div>;
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <Link to="/collections" className="text-sm font-semibold text-neel-800 hover:underline">← All collections</Link>
      <h1 className="mt-3 text-4xl font-semibold">{data.name}</h1>
      <p className="mt-2 max-w-2xl text-muted">{data.description}</p>
      <div className="mt-8"><ProductGrid products={data.products} linkState={DISCOVER_STATE} /></div>
    </div>
  );
}

/* -------------------------------- Compare -------------------------------- */

type Row = { label: string; render: (p: ProductDetail) => React.ReactNode; text?: (p: ProductDetail) => string };

const priceRange = (p: ProductDetail) => {
  const prices = p.variants.map((v) => v.price);
  const [min, max] = [Math.min(...prices), Math.max(...prices)];
  return `${formatINR(min)}${max > min ? `–${formatINR(max)}` : ''}${perUnit(p.priceUnit)}`;
};

const ROWS: Row[] = [
  { label: 'Price', render: (p) => <span className="font-bold">{priceRange(p)}</span>, text: priceRange },
  { label: 'Minimum order', render: (p) => formatQty(Math.min(...p.variants.map((v) => v.moq)), p.priceUnit), text: (p) => String(Math.min(...p.variants.map((v) => v.moq))) },
  { label: 'Bulk pricing', render: (p) => (p.variants.some((v) => v.tiers.length) ? 'Yes' : 'No'), text: (p) => String(p.variants.some((v) => v.tiers.length)) },
  { label: 'Material', render: (p) => titleCase(p.material), text: (p) => p.material },
  { label: 'Composition', render: (p) => <FibreBar fibres={p.fibres} />, text: (p) => p.fibres.map((f) => `${f.percentage}${f.fibre}`).join() },
  { label: 'Weight', render: (p) => <GsmScale gsm={p.gsm} />, text: (p) => String(p.gsm) },
  { label: 'Weave', render: (p) => (p.weaveType ? titleCase(p.weaveType) : '—'), text: (p) => p.weaveType ?? '' },
  { label: 'Pattern', render: (p) => titleCase(p.pattern), text: (p) => p.pattern },
  { label: 'Width', render: (p) => widthsOf(p).map((w) => `${w}"`).join(', ') || '—', text: (p) => widthsOf(p).join() },
  {
    label: 'Colours',
    render: (p) => (
      <span className="flex flex-wrap gap-1">{p.variants.map((v) => <span key={v.id} title={v.colourName ?? ''} className="size-4 rounded-full ring-1 ring-black/15" style={{ background: v.colourHex ?? '#ddd' }} />)}</span>
    ),
  },
  { label: 'In stock', render: (p) => { const a = p.variants.reduce((s, v) => s + v.available, 0); return a > 0 ? <span className="text-leaf-700">{formatQty(a, p.priceUnit)}</span> : <span className="text-madder-700">Out of stock</span>; } },
  { label: 'Seller', render: (p) => <>{p.seller.name}<br /><span className="text-xs text-muted">{p.seller.location}</span></>, text: (p) => p.seller.slug },
  { label: 'Care', render: (p) => <span className="text-xs">{p.careInstructions}</span> },
];

export function ComparePage() {
  const items = useCompareStore((s) => s.items);
  const remove = useCompareStore((s) => s.remove);
  const ids = items.map((i) => i.id);
  const { data, isPending, error } = useCompare(ids);
  useEffect(() => {
    document.title = 'Compare fabrics · ThreadKart';
  }, []);

  if (!ids.length) {
    return <EmptyState icon={<GitCompareArrows className="size-6" />} title="Nothing to compare yet" action={<ButtonLink to="/search">Browse fabrics</ButtonLink>}>Tap “Compare” on up to four fabrics to see them side by side.</EmptyState>;
  }
  if (isPending) return <PageLoader />;
  if (error) return <div className="mx-auto max-w-3xl p-6"><Alert tone="error">{(error as Error).message}</Alert></div>;
  const products = data ?? [];

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <h1 className="text-3xl font-semibold sm:text-4xl">Compare fabrics</h1>
      <p className="mt-1 text-sm text-muted">Rows where the fabrics differ are highlighted.</p>
      <div className="mt-6 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-white">
        <table className="w-full min-w-[640px] table-fixed text-sm">
          <colgroup><col className="w-36" />{products.map((p) => <col key={p.id} />)}</colgroup>
          <thead>
            <tr>
              <th className="p-3" />
              {products.map((p) => (
                <th key={p.id} className="p-3 text-left align-top font-normal">
                  <div className="relative">
                    <button onClick={() => remove(p.id)} className="absolute -top-1 -right-1 rounded-full bg-white p-1 text-muted shadow hover:text-ink" aria-label={`Remove ${p.name}`}><X className="size-3.5" /></button>
                    <Link to={productPath(p)}>
                      <img src={p.images[0] ? sizedImage(p.images[0].url, 480) : undefined} alt="" loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
                      <p className="mt-2 font-sans font-semibold hover:text-neel-800">{p.name}</p>
                    </Link>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => {
              const differs = row.text && products.length > 1 && new Set(products.map(row.text)).size > 1;
              return (
                <tr key={row.label} className={cn('border-t border-line', differs && 'bg-haldi-50/60')}>
                  <th scope="row" className="p-3 text-left align-top text-xs font-bold tracking-wide text-muted uppercase">{row.label}</th>
                  {products.map((p) => <td key={p.id} className="p-3 align-top">{row.render(p)}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {products.length < ids.length && <p className="mt-3 text-sm text-muted">Some fabrics are no longer available and were left out.</p>}
    </div>
  );
}

export function MetreCalculatorPage() {
  useEffect(() => {
    document.title = 'Fabric metre calculator · ThreadKart';
  }, []);
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <p className="text-sm font-bold tracking-wider text-madder-700 uppercase">Tools</p>
      <h1 className="mt-1 text-4xl font-semibold">Fabric metre calculator</h1>
      <p className="mt-2 text-muted">Work out how much fabric to buy for clothing, curtains or cushion covers before you order. On any fabric page, the calculator fills in that fabric’s width for you.</p>
      <div className="mt-8"><MetreCalculator /></div>
      <Link to="/search" className="mt-6 inline-flex items-center gap-1 font-semibold text-neel-800 hover:underline">Browse fabrics <ArrowRight className="size-4" /></Link>
    </div>
  );
}
