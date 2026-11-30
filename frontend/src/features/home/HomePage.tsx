import { ArrowRight, Calculator, Camera, Layers, MessageCircle, Ruler, Scissors, Sparkles } from 'lucide-react';
import { Link } from 'react-router';
import { ButtonLink } from '../../components/ui/Button';
import type { CategoryNode } from '@threadkart/shared';
import { useCategories, useDiscover, useProducts } from '../catalogue/api';
import { sizedImage } from '../../lib/images';
import { ProductRail, ProductRailSkeleton } from '../catalogue/components/ProductCard';
import { cn } from '../../lib/cn';

/**
 * Category tiles use CSS-drawn "swatches" (no stock photos) until real seller
 * product images arrive in Phase 2. Each texture hints at the fabric.
 */
const SWATCHES = [
  { label: 'Cotton', slug: 'cotton', note: 'Cambric, mulmul, poplin', style: 'bg-[#f1ebe0] [background-image:repeating-linear-gradient(0deg,rgb(0_0_0/0.035)_0_1px,transparent_1px_4px),repeating-linear-gradient(90deg,rgb(0_0_0/0.035)_0_1px,transparent_1px_4px)]' },
  { label: 'Silk', slug: 'silk', note: 'Banarasi, Kanjivaram, tussar', style: 'bg-[linear-gradient(135deg,#7a1f2b,#b5452b_45%,#d99a1e_52%,#7a1f2b)]' },
  { label: 'Linen', slug: 'linen', note: 'Breathable, slubbed', style: 'bg-[#cfc3ad] [background-image:repeating-linear-gradient(90deg,rgb(255_255_255/0.18)_0_2px,transparent_2px_7px),repeating-linear-gradient(0deg,rgb(0_0_0/0.06)_0_1px,transparent_1px_5px)]' },
  { label: 'Prints', slug: 'printed-fabrics', note: 'Block, kalamkari, floral', style: 'bg-[#f6efe2] [background-image:radial-gradient(circle_at_center,#b5452b_0_3px,transparent_4px),radial-gradient(circle_at_center,#1f2a5a_0_2px,transparent_3px)] [background-size:22px_22px,22px_22px] [background-position:0_0,11px_11px]' },
  { label: 'Shirting & Suiting', slug: 'shirting-suiting', note: 'Twill, oxford, checks', style: 'bg-[#e9edf6] [background-image:repeating-linear-gradient(90deg,#2f3d7a33_0_3px,transparent_3px_14px),repeating-linear-gradient(0deg,#2f3d7a33_0_3px,transparent_3px_14px)]' },
  { label: 'Sarees', slug: 'saree-materials', note: 'Unstitched, with zari borders', style: 'bg-[linear-gradient(180deg,#1f2a5a_0_70%,#d99a1e_70%_76%,#b5452b_76%)]' },
  { label: 'Embroidered', slug: 'embroidered-fabrics', note: 'Chikankari, aari, zardozi', style: 'bg-[#faf6ef] [background-image:radial-gradient(circle,#c9573b_0_1.5px,transparent_2px)] [background-size:9px_9px]' },
  { label: 'Home Furnishing', slug: 'home-furnishing', note: 'Curtains, upholstery, linen', style: 'bg-[#4b6a5a] [background-image:repeating-linear-gradient(45deg,rgb(255_255_255/0.08)_0_6px,transparent_6px_12px)]' },
];

const AI_FEATURES = [
  { Icon: Camera, title: 'Search with a photo', text: 'Saw a saree, kurti or fabric you love? Upload a picture and find similar ones in stock.', to: '/image-search', phase: 5 },
  { Icon: MessageCircle, title: 'Ask the fabric assistant', text: '“Breathable cotton under ₹300/m for summer kurtis.” Answers come only from real listings.', to: '/assistant', phase: 6 },
  { Icon: Layers, title: 'Find what matches', text: 'Pick a saree and get blouse, lining and contrast fabrics, with the reason each one works.', to: '/collections', phase: 7 },
] as const;

/** Highest phase whose AI feature is live. */
const LIVE_PHASE = 7;
const NO_EXCLUDE: string[] = [];

function HomeRails() {
  const { data } = useDiscover(NO_EXCLUDE);
  const festival = data?.collections[0];
  if (!data) {
    // Reserve the rails' space while Discover loads (otherwise "Shop by fabric" jumps down: layout shift).
    return (
      <>
        <section className="mx-auto max-w-7xl px-6 pt-16"><ProductRailSkeleton /></section>
        <section className="mx-auto max-w-7xl px-6 pt-14"><ProductRailSkeleton /></section>
      </>
    );
  }
  return (
    <>
      {festival && (
        <section className="mx-auto max-w-7xl px-6 pt-16">
          <div className="mb-4 flex items-end justify-between gap-4">
            <div>
              <h2 className="text-3xl font-semibold sm:text-4xl">{festival.name}</h2>
              <p className="mt-1 text-muted">{festival.description}</p>
            </div>
            <Link to={`/collections/${festival.slug}`} className="shrink-0 font-semibold text-neel-800 hover:underline">See the edit →</Link>
          </div>
          <ProductRail products={festival.products} linkState={{ source: 'DISCOVER' }} />
        </section>
      )}
      {data.newArrivals.length > 0 && (
        <section className="mx-auto max-w-7xl px-6 pt-14">
          <div className="mb-4 flex items-end justify-between gap-4">
            <h2 className="text-3xl font-semibold sm:text-4xl">New on the loom</h2>
            <Link to="/collections" className="shrink-0 font-semibold text-neel-800 hover:underline">Discover more →</Link>
          </div>
          <ProductRail products={data.newArrivals} linkState={{ source: 'DISCOVER' }} />
        </section>
      )}
    </>
  );
}


export function HomePage() {
  return (
    <>
      {/* Hero */}
      <section className="weave relative overflow-hidden bg-neel-800 text-cream">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-6 py-16 lg:grid-cols-[1.1fr_0.9fr] lg:py-24">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-sm font-semibold text-haldi-100">
              <Sparkles className="size-4" /> Ready to wear · By the metre · Wholesale
            </p>
            <h1 className="mt-6 text-5xl leading-[1.05] font-semibold sm:text-6xl">
              Sarees, suits &amp; fabric,<br />straight from the <em className="text-haldi-400 not-italic">loom</em>.
            </h1>
            <p className="mt-6 max-w-xl text-lg text-cream/80">
              Handloom sarees, lehengas, kurtis and everyday wear, plus fabric by the metre, directly from weavers, makers and mills. Pick your size, or order a swatch first.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <ButtonLink to="/collections" variant="accent" size="lg">Discover collections <ArrowRight className="size-4.5" /></ButtonLink>
              <ButtonLink to="/image-search" variant="light" size="lg"><Camera className="size-4.5" /> Search by photo</ButtonLink>
            </div>
          </div>
          {/* A stacked "bolt" composition drawn with the category swatches */}
          <div className="relative mx-auto hidden h-80 w-full max-w-md lg:block" aria-hidden="true">
            {SWATCHES.slice(0, 4).map((s, i) => (
              <div key={s.slug} className={cn('absolute h-56 w-64 rounded-2xl shadow-2xl ring-1 ring-black/10', s.style)} style={{ left: `${i * 46}px`, top: `${i * 26}px`, transform: `rotate(${-8 + i * 5}deg)` }} />
            ))}
          </div>
        </div>
        <div className="selvedge h-2" aria-hidden="true" />
      </section>

      <HomeRails />

      <ShopByStyle />

      {/* Categories */}
      <section className="mx-auto max-w-7xl px-6 py-16">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-3xl font-semibold sm:text-4xl">Shop by fabric</h2>
            <p className="mt-2 text-muted">Every listing carries a Fabric Passport: fibre mix, GSM, weave, width and care.</p>
          </div>
          <Link to="/collections" className="font-semibold text-neel-800 hover:underline">Explore something new →</Link>
        </div>
        <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">
          {SWATCHES.map((s) => (
            <li key={s.slug}>
              <Link to={`/c/${s.slug}`} className="group block overflow-hidden rounded-[var(--radius-card)] border border-line bg-white shadow-[var(--shadow-card)] transition-transform hover:-translate-y-0.5">
                <div className={cn('aspect-[4/3]', s.style)} />
                <div className="p-4">
                  <p className="font-semibold group-hover:text-neel-800">{s.label}</p>
                  <p className="mt-0.5 text-sm text-muted">{s.note}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {/* AI features */}
      <section className="border-y border-line bg-white">
        <div className="mx-auto max-w-7xl px-6 py-16">
          <h2 className="max-w-2xl text-3xl font-semibold sm:text-4xl">Shopping for fabric is hard to put into words. We help.</h2>
          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {AI_FEATURES.map(({ Icon, title, text, to, phase }) => (
              <Link key={title} to={to} className="group rounded-[var(--radius-card)] border border-line bg-cream p-6 hover:border-neel-200">
                <div className="flex size-12 items-center justify-center rounded-xl bg-neel-800 text-cream"><Icon className="size-6" /></div>
                <h3 className="mt-5 font-sans text-lg font-bold">{title}</h3>
                <p className="mt-2 text-muted">{text}</p>
                <p className="mt-4 text-xs font-bold tracking-wider text-madder-700 uppercase">{phase <= LIVE_PHASE ? 'Try it now →' : `Coming in Phase ${phase}`}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Buying tools */}
      <section className="mx-auto grid max-w-7xl gap-6 px-6 py-16 md:grid-cols-3">
        {[
          { Icon: Scissors, title: 'Swatch first', text: 'Order a small sample to check colour and hand-feel before a bulk order.' },
          { Icon: Calculator, title: 'Metre calculator', text: 'Know exactly how many metres a kurta, blouse or pair of curtains needs at your fabric’s width.' },
          { Icon: Ruler, title: 'Wholesale tiers', text: 'Prices drop automatically as quantity crosses each seller’s tier. MOQs are shown up front.' },
        ].map(({ Icon, title, text }) => (
          <div key={title} className="flex gap-4">
            <Icon className="mt-1 size-6 shrink-0 text-madder-600" />
            <div>
              <h3 className="font-sans text-lg font-bold">{title}</h3>
              <p className="mt-1 text-muted">{text}</p>
            </div>
          </div>
        ))}
      </section>

      {/* Seller CTA */}
      <section className="mx-auto max-w-7xl px-6">
        <div className="weave flex flex-col items-start justify-between gap-6 rounded-3xl bg-madder-600 p-10 text-white md:flex-row md:items-center">
          <div>
            <h2 className="text-3xl font-semibold">Make fabric? Sell it here.</h2>
            <p className="mt-2 max-w-xl text-white/85">Set MOQs and wholesale tiers, offer swatches, and see what buyers search for, including fabrics nobody lists yet.</p>
          </div>
          <ButtonLink to="/sell" variant="light" size="lg" className="shrink-0">Register your business</ButtonLink>
        </div>
      </section>
    </>
  );
}

/** Clothing tiles, each showing the first product of its category (so they work with real seller photos too). */
const STYLE_TILES: { slug: string; label: string }[] = [
  { slug: 'sarees', label: 'Sarees' },
  { slug: 'lehenga-cholis', label: 'Lehenga cholis' },
  { slug: 'salwar-suits', label: 'Churidar & salwar suits' },
  { slug: 'anarkali-suits', label: 'Anarkali & Mastani' },
  { slug: 'kurtis', label: 'Kurtis' },
  { slug: 'dresses', label: 'Dresses' },
  { slug: 'tops', label: 'Tops & crop tops' },
  { slug: 'tshirts', label: 'T-shirts' },
  { slug: 'nighties', label: 'Nightwear' },
  { slug: 'mens-kurtas', label: 'Men\'s kurta sets' },
];

function liveSlugs(tree: CategoryNode[] | undefined): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: CategoryNode[]) => nodes.forEach((n) => { if (n.productCount > 0) out.add(n.slug); walk(n.children); });
  walk(tree ?? []);
  return out;
}

function StyleTile({ slug, label }: { slug: string; label: string }) {
  const { data } = useProducts(`category=${slug}&pageSize=1&sort=popular`);
  const p = data?.items[0];
  return (
    <li>
      <Link to={`/c/${slug}`} className="group block overflow-hidden rounded-[var(--radius-card)] border border-line bg-white shadow-[var(--shadow-card)] transition-transform hover:-translate-y-0.5">
        <div className="aspect-square bg-cream-200">
          {p?.image && <img src={sizedImage(p.image.url, 360)} alt="" loading="lazy" className="size-full object-cover transition group-hover:scale-[1.03]" />}
        </div>
        <p className="p-3 text-center text-sm font-semibold group-hover:text-neel-800">{label}</p>
      </Link>
    </li>
  );
}

function ShopByStyle() {
  const { data: tree } = useCategories();
  const live = liveSlugs(tree);
  const tiles = STYLE_TILES.filter((t) => live.has(t.slug));
  if (!tiles.length) return null;
  return (
    <section className="mx-auto max-w-7xl px-6 pt-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-3xl font-semibold sm:text-4xl">Shop by style</h2>
          <p className="mt-2 text-muted">Ready to wear, in your size. Handloom and festive pieces straight from the makers.</p>
        </div>
        <Link to="/c/womens-ethnic" className="font-semibold text-neel-800 hover:underline">All ethnic wear →</Link>
      </div>
      <ul className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((t) => <StyleTile key={t.slug} {...t} />)}
      </ul>
    </section>
  );
}
