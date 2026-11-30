import { useState } from 'react';
import { Info, Sparkles } from 'lucide-react';
import type { MatchItem } from '@threadkart/shared';
import { cn } from '../../../lib/cn';
import { useProductMatches } from '../api';
import { ProductCard } from './ProductCard';

function MatchCard({ m, kind }: { m: MatchItem; kind: 'complement' | 'similar' }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="relative flex w-56 shrink-0 snap-start flex-col sm:w-60">
      <ProductCard product={m.product} linkState={{ source: 'MATCHING' }} />
      <div className="mt-2 px-1 text-xs">
        {kind === 'complement' && (m.role || m.colour) && (
          <p className="font-semibold text-neel-800">{[m.role && m.role.charAt(0).toUpperCase() + m.role.slice(1), m.colour && `in ${m.colour}`].filter(Boolean).join(' ')}</p>
        )}
        {m.reasons.length > 0 && (
          <>
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="mt-1 inline-flex items-center gap-1 font-semibold text-muted hover:text-ink">
              <Info className="size-3.5" /> Why this matches
            </button>
            <ul className={cn('mt-1 space-y-0.5 text-muted', !open && 'sr-only')}>
              {m.reasons.map((r) => <li key={r.code} className="flex gap-1.5"><span aria-hidden="true">·</span>{r.text}</li>)}
            </ul>
          </>
        )}
      </div>
    </li>
  );
}

function Row({ title, subtitle, items, kind }: { title: string; subtitle: string; items: MatchItem[]; kind: 'complement' | 'similar' }) {
  if (!items.length) return null;
  return (
    <section aria-label={title}>
      <h2 className="flex items-center gap-2 text-2xl font-semibold">{kind === 'complement' && <Sparkles className="size-5 text-madder-700" />}{title}</h2>
      <p className="mt-1 text-sm text-muted">{subtitle}</p>
      <ul className="relative mt-4 -mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-2">{items.map((m) => <MatchCard key={m.product.id} m={m} kind={kind} />)}</ul>
    </section>
  );
}

/** Coordinates and alternatives for the product page; hidden entirely when matching is unavailable. */
export function MatchesSection({ productId, colourHex, colourName }: { productId: string; colourHex: string | null; colourName: string | null }) {
  const { data } = useProductMatches(productId, colourHex);
  if (!data?.available) return null;
  return (
    <div className="mt-16 space-y-12">
      <Row
        title="Pairs well with"
        subtitle={`Fabrics to make alongside this one${colourName ? `, matched to ${colourName}` : ''}. Chosen by colour harmony, print balance, weight and occasion.`}
        items={data.complements}
        kind="complement"
      />
      <Row title="More like this" subtitle="Alternatives with a similar look, fibre, weight and use, from different sellers where possible." items={data.similar} kind="similar" />
    </div>
  );
}
