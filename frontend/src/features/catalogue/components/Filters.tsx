import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { COLOUR_FAMILY_HEX, type ProductFacets } from '@threadkart/shared';
import { cn } from '../../../lib/cn';
import { formatINR } from '../../../lib/format';

/** Filter state lives in the URL. These helpers read/write list-valued params. */
export const listParam = (params: URLSearchParams, key: string) => (params.get(key) ?? '').split(',').filter(Boolean);

export const GSM_PRESETS = [
  { key: 'sheer', label: 'Sheer (under 60)', min: undefined, max: 59 },
  { key: 'light', label: 'Light (60–110)', min: 60, max: 110 },
  { key: 'medium', label: 'Medium (111–260)', min: 111, max: 260 },
  { key: 'heavy', label: 'Heavy (over 260)', min: 261, max: undefined },
] as const;

export const WIDTH_PRESETS = [
  { key: 'narrow', label: 'Up to 44"', min: undefined, max: 44 },
  { key: 'standard', label: '45"–58"', min: 45, max: 58 },
  { key: 'wide', label: 'Wider than 58"', min: 59, max: undefined },
] as const;

function Section({ title, children, defaultOpen = true }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-line py-4">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between text-sm font-bold">
        {title}
        <ChevronDown className={cn('size-4 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="mt-3">{children}</div>}
    </div>
  );
}

function CheckList({ options, selected, onToggle }: { options: { value: string; label: string; count?: number }[]; selected: string[]; onToggle: (v: string) => void }) {
  return (
    <ul className="space-y-1.5">
      {options.map((o) => (
        <li key={o.value}>
          <label className="flex cursor-pointer items-center gap-2.5 text-sm">
            <input type="checkbox" checked={selected.includes(o.value)} onChange={() => onToggle(o.value)} className="size-4 rounded accent-neel-800" />
            <span className="flex-1">{o.label}</span>
            {o.count !== undefined && <span className="text-xs text-muted tabular-nums">{o.count}</span>}
          </label>
        </li>
      ))}
    </ul>
  );
}

function PriceRange({ params, bounds, onApply }: { params: URLSearchParams; bounds: ProductFacets['price']; onApply: (min?: string, max?: string) => void }) {
  const [min, setMin] = useState(params.get('priceMin') ?? '');
  const [max, setMax] = useState(params.get('priceMax') ?? '');
  useEffect(() => {
    setMin(params.get('priceMin') ?? '');
    setMax(params.get('priceMax') ?? '');
  }, [params]);
  const input = 'h-9 w-full rounded-lg border border-line px-2.5 text-sm focus:border-neel-400 focus:outline-none';
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(min || undefined, max || undefined);
      }}
    >
      <div className="flex items-center gap-2">
        <input aria-label="Minimum price" inputMode="numeric" placeholder={bounds ? `₹${Math.floor(bounds.min)}` : 'Min'} value={min} onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))} className={input} />
        <span className="text-muted">–</span>
        <input aria-label="Maximum price" inputMode="numeric" placeholder={bounds ? `₹${Math.ceil(bounds.max)}` : 'Max'} value={max} onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))} className={input} />
      </div>
      <button type="submit" className="text-sm font-semibold text-neel-800 hover:underline">Apply price</button>
      {bounds && <p className="text-xs text-muted">Prices here range from {formatINR(bounds.min)} to {formatINR(bounds.max)}</p>}
    </form>
  );
}

export interface FilterPanelProps {
  params: URLSearchParams;
  facets?: ProductFacets;
  setParam: (key: string, value: string | undefined) => void;
  setMany: (entries: Record<string, string | undefined>) => void;
}

export function FilterPanel({ params, facets, setParam, setMany }: FilterPanelProps) {
  const toggleList = (key: string, value: string) => {
    const cur = listParam(params, key);
    const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
    setParam(key, next.length ? next.join(',') : undefined);
  };
  const gsmKey = GSM_PRESETS.find((g) => String(g.min ?? '') === (params.get('gsmMin') ?? '') && String(g.max ?? '') === (params.get('gsmMax') ?? ''))?.key;
  const widthKey = WIDTH_PRESETS.find((w) => String(w.min ?? '') === (params.get('widthMin') ?? '') && String(w.max ?? '') === (params.get('widthMax') ?? ''))?.key;
  const colours = listParam(params, 'colour');

  return (
    <div>
      <Section title="Availability">
        <label className="flex items-center gap-2.5 text-sm">
          <input type="checkbox" checked={params.get('inStock') === 'true'} onChange={(e) => setParam('inStock', e.target.checked ? 'true' : undefined)} className="size-4 accent-neel-800" />
          In stock only
        </label>
      </Section>
      <Section title="Buying">
        <div className="space-y-1.5 text-sm">
          {[
            ['', 'Any'],
            ['retail', 'Retail (by the metre / piece)'],
            ['wholesale', 'Wholesale pricing'],
          ].map(([v, label]) => (
            <label key={v} className="flex items-center gap-2.5">
              <input type="radio" name="channel" checked={(params.get('channel') ?? '') === v} onChange={() => setParam('channel', v || undefined)} className="size-4 accent-neel-800" />
              {label}
            </label>
          ))}
          <label className="flex items-center gap-2.5 pt-1">
            <input type="checkbox" checked={params.get('moqMax') === '1'} onChange={(e) => setParam('moqMax', e.target.checked ? '1' : undefined)} className="size-4 accent-neel-800" />
            No minimum order
          </label>
        </div>
      </Section>
      {facets && facets.materials.length > 1 && (
        <Section title="Material">
          <CheckList options={facets.materials} selected={listParam(params, 'material')} onToggle={(v) => toggleList('material', v)} />
        </Section>
      )}
      {facets && facets.colours.length > 0 && (
        <Section title="Colour">
          <div className="flex flex-wrap gap-2">
            {facets.colours.map((c) => {
              const active = colours.includes(c.value);
              const hex = COLOUR_FAMILY_HEX[c.value as keyof typeof COLOUR_FAMILY_HEX];
              return (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => toggleList('colour', c.value)}
                  aria-pressed={active}
                  title={`${c.label} (${c.count})`}
                  className={cn('flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1 text-xs font-semibold', active ? 'border-neel-800 bg-neel-50 text-neel-900' : 'border-line bg-white hover:border-neel-200')}
                >
                  <span className="size-4 rounded-full ring-1 ring-black/15" style={{ background: hex }} />
                  {c.label}
                </button>
              );
            })}
          </div>
        </Section>
      )}
      {facets && facets.patterns.length > 1 && (
        <Section title="Pattern">
          <CheckList options={facets.patterns} selected={listParam(params, 'pattern')} onToggle={(v) => toggleList('pattern', v)} />
        </Section>
      )}
      <Section title="Price">
        <PriceRange params={params} bounds={facets?.price ?? null} onApply={(min, max) => setMany({ priceMin: min, priceMax: max })} />
      </Section>
      <Section title="Weight (GSM)" defaultOpen={false}>
        <CheckList
          options={GSM_PRESETS.map((g) => ({ value: g.key, label: g.label }))}
          selected={gsmKey ? [gsmKey] : []}
          onToggle={(k) => {
            const g = GSM_PRESETS.find((x) => x.key === k)!;
            setMany(gsmKey === k ? { gsmMin: undefined, gsmMax: undefined } : { gsmMin: g.min?.toString(), gsmMax: g.max?.toString() });
          }}
        />
      </Section>
      <Section title="Width" defaultOpen={false}>
        <CheckList
          options={WIDTH_PRESETS.map((w) => ({ value: w.key, label: w.label }))}
          selected={widthKey ? [widthKey] : []}
          onToggle={(k) => {
            const w = WIDTH_PRESETS.find((x) => x.key === k)!;
            setMany(widthKey === k ? { widthMin: undefined, widthMax: undefined } : { widthMin: w.min?.toString(), widthMax: w.max?.toString() });
          }}
        />
      </Section>
      {facets && facets.sellers.length > 1 && (
        <Section title="Seller" defaultOpen={false}>
          <CheckList options={facets.sellers} selected={listParam(params, 'seller')} onToggle={(v) => toggleList('seller', v)} />
        </Section>
      )}
    </div>
  );
}

/** Removable chips summarising active filters. */
export function ActiveFilters({ params, facets, onRemove, onClear }: { params: URLSearchParams; facets?: ProductFacets; onRemove: (key: string, value?: string) => void; onClear: () => void }) {
  const chips: { key: string; value?: string; label: string }[] = [];
  const labelFrom = (list: { value: string; label: string }[] | undefined, v: string) => list?.find((x) => x.value === v)?.label ?? v;
  for (const v of listParam(params, 'material')) chips.push({ key: 'material', value: v, label: labelFrom(facets?.materials, v) });
  for (const v of listParam(params, 'colour')) chips.push({ key: 'colour', value: v, label: labelFrom(facets?.colours, v) });
  for (const v of listParam(params, 'pattern')) chips.push({ key: 'pattern', value: v, label: labelFrom(facets?.patterns, v) });
  for (const v of listParam(params, 'seller')) chips.push({ key: 'seller', value: v, label: labelFrom(facets?.sellers, v) });
  const nice = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');
  for (const v of listParam(params, 'usage')) chips.push({ key: 'usage', value: v, label: `For ${nice(v).toLowerCase()}` });
  for (const v of listParam(params, 'occasion')) chips.push({ key: 'occasion', value: v, label: nice(v) });
  if (params.get('priceMin') || params.get('priceMax')) chips.push({ key: 'price', label: `₹${params.get('priceMin') ?? 0} – ${params.get('priceMax') ? `₹${params.get('priceMax')}` : 'any'}` });
  if (params.get('gsmMin') || params.get('gsmMax')) chips.push({ key: 'gsm', label: `GSM ${params.get('gsmMin') ?? '0'}–${params.get('gsmMax') ?? '∞'}` });
  if (params.get('widthMin') || params.get('widthMax')) chips.push({ key: 'width', label: `Width ${params.get('widthMin') ?? '0'}–${params.get('widthMax') ?? '∞'}"` });
  if (params.get('inStock')) chips.push({ key: 'inStock', label: 'In stock' });
  if (params.get('channel')) chips.push({ key: 'channel', label: params.get('channel') === 'wholesale' ? 'Wholesale' : 'Retail' });
  if (params.get('moqMax')) chips.push({ key: 'moqMax', label: params.get('moqMax') === '1' ? 'No minimum' : `Minimum order ≤ ${params.get('moqMax')}` });
  if (!chips.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((c) => (
        <button key={`${c.key}-${c.value ?? ''}`} onClick={() => onRemove(c.key, c.value)} className="flex items-center gap-1 rounded-full bg-neel-800 py-1 pr-2 pl-3 text-xs font-semibold text-cream hover:bg-neel-900" aria-label={`Remove filter ${c.label}`}>
          {c.label} <X className="size-3.5" />
        </button>
      ))}
      <button onClick={onClear} className="text-xs font-semibold text-madder-700 hover:underline">Clear all</button>
    </div>
  );
}
