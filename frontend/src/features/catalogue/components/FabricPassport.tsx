/**
 * Fabric Passport: the standardised textile specification card.
 * Same component on product pages and in Compare, so every listing is described the
 * same way. Missing values say "Not specified" rather than guessing.
 */
import { Droplets, Layers, Ruler, Scale, Shirt, Sparkles, Waves } from 'lucide-react';
import type { ProductDetail } from '@threadkart/shared';
import { gsmBand, titleCase } from '@threadkart/shared';
import { cn } from '../../../lib/cn';
import { inchesToCm } from '../../../lib/format';

const FIBRE_COLOURS = ['#1F2A5A', '#B5452B', '#D99A1E', '#2F7A4B', '#5E2E86', '#6F4E37'];

export function FibreBar({ fibres }: { fibres: ProductDetail['fibres'] }) {
  if (!fibres.length) return <p className="text-sm text-muted">Not specified</p>;
  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full ring-1 ring-line" role="img" aria-label={fibres.map((f) => `${f.percentage}% ${f.fibre}`).join(', ')}>
        {fibres.map((f, i) => (
          <span key={f.fibre} style={{ width: `${f.percentage}%`, background: FIBRE_COLOURS[i % FIBRE_COLOURS.length] }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {fibres.map((f, i) => (
          <li key={f.fibre} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: FIBRE_COLOURS[i % FIBRE_COLOURS.length] }} />
            <span className="font-semibold">{f.percentage}%</span> {f.fibre}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GsmScale({ gsm }: { gsm: number | null }) {
  const band = gsmBand(gsm);
  if (!band) return <p className="text-sm text-muted">Not specified</p>;
  return (
    <div>
      <p className="text-sm"><span className="font-semibold">{gsm} GSM</span> · {band.label}</p>
      <div className="relative mt-2 h-2 rounded-full bg-gradient-to-r from-neel-50 via-neel-200 to-neel-800" aria-hidden="true">
        <span className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-madder-600 shadow" style={{ left: `${band.position * 100}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted" aria-hidden="true"><span>Sheer</span><span>Medium</span><span>Heavy</span></div>
    </div>
  );
}

function Row({ icon: Icon, label, children }: { icon: typeof Ruler; label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-3 border-t border-line py-3.5 first:border-t-0 sm:grid-cols-[auto_9rem_1fr]">
      <Icon className="mt-0.5 size-4.5 text-neel-800" aria-hidden="true" />
      <dt className="text-sm font-semibold text-muted">{label}</dt>
      <dd className="col-span-2 text-sm sm:col-span-1">{children}</dd>
    </div>
  );
}

export function widthsOf(p: ProductDetail): number[] {
  return [...new Set(p.variants.map((v) => v.widthInches).filter((w): w is number => w !== null))].sort((a, b) => a - b);
}

export function FabricPassport({ product: p, className }: { product: ProductDetail; className?: string }) {
  const widths = widthsOf(p);
  return (
    <section className={cn('rounded-[var(--radius-card)] border border-line bg-white', className)} aria-labelledby="passport-title">
      <header className="flex items-center justify-between gap-3 border-b border-line bg-cream px-5 py-3.5">
        <h2 id="passport-title" className="font-sans text-base font-bold">Fabric Passport</h2>
        <span className="selvedge h-1.5 w-16 rounded-full" aria-hidden="true" />
      </header>
      <dl className="px-5">
        <Row icon={Layers} label="Composition"><FibreBar fibres={p.fibres} /></Row>
        <Row icon={Scale} label="Weight"><GsmScale gsm={p.gsm} /></Row>
        <Row icon={Waves} label="Weave">{p.weaveType ? titleCase(p.weaveType) : 'Not specified'}</Row>
        <Row icon={Ruler} label="Width">{widths.length ? widths.map((w) => `${w}" (${inchesToCm(w)} cm)`).join(' · ') : 'Not specified'}</Row>
        <Row icon={Sparkles} label="Pattern & feel">{titleCase(p.pattern)}{p.texture ? ` · ${p.texture}` : ''}</Row>
        <Row icon={Shirt} label="Best for">
          {p.usageTags.length ? (
            <span className="flex flex-wrap gap-1.5">{p.usageTags.map((u) => <span key={u} className="rounded-full bg-neel-50 px-2 py-0.5 text-xs font-semibold text-neel-800">{titleCase(u)}</span>)}</span>
          ) : 'Not specified'}
        </Row>
        <Row icon={Droplets} label="Care">{p.careInstructions ?? 'Not specified'}</Row>
      </dl>
    </section>
  );
}
