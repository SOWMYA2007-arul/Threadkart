import { useMemo, useState } from 'react';
import { Calculator, Info } from 'lucide-react';
import {
  estimateCurtains,
  estimateCushions,
  estimateGarment,
  GARMENT_TABLE,
  SIZE_FACTOR,
  type GarmentPreset,
  type GarmentSize,
  type MetreEstimate,
} from '@threadkart/shared';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';

type Mode = 'garment' | 'curtains' | 'cushions';

interface Props {
  /** Pre-fill from the product: fabric width in inches and the seller's quantity step. */
  widthInches?: number | null;
  qtyStep?: number;
  /** Suggest pattern-matching allowance for printed / striped fabrics. */
  patterned?: boolean;
  /** Suggest shrinkage allowance for natural fibres. */
  natural?: boolean;
  onUse?: (metres: number) => void;
  compact?: boolean;
}

const numberInput = 'h-10 w-full rounded-lg border border-line bg-white px-3 text-sm focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none';

export function MetreCalculator({ widthInches, qtyStep = 0.5, patterned = false, natural = false, onUse, compact }: Props) {
  const [mode, setMode] = useState<Mode>('garment');
  const [garment, setGarment] = useState<GarmentPreset>('KURTA');
  const [size, setSize] = useState<GarmentSize>('M');
  const [quantity, setQuantity] = useState(1);
  const [width, setWidth] = useState<number>(widthInches ?? 44);
  const [windowCm, setWindowCm] = useState(150);
  const [dropCm, setDropCm] = useState(210);
  const [windows, setWindows] = useState(1);
  const [cushionCm, setCushionCm] = useState(40);
  const [cushions, setCushions] = useState(4);
  const [patternMatch, setPatternMatch] = useState(patterned);
  const [shrinkage, setShrinkage] = useState(natural);

  const result = useMemo<{ estimate?: MetreEstimate; error?: string }>(() => {
    try {
      const allowances = { patternMatch, shrinkage };
      if (mode === 'garment') return { estimate: estimateGarment({ garment, widthInches: width, size, quantity, qtyStep, allowances }) };
      if (mode === 'curtains') return { estimate: estimateCurtains({ windowWidthCm: windowCm, dropCm, widthInches: width, windows, qtyStep, allowances }) };
      return { estimate: estimateCushions({ sizeCm: cushionCm, count: cushions, widthInches: width, qtyStep }) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [mode, garment, size, quantity, width, qtyStep, windowCm, dropCm, windows, cushionCm, cushions, patternMatch, shrinkage]);

  const field = (label: string, input: React.ReactNode) => (
    <label className="block space-y-1 text-sm">
      <span className="font-semibold">{label}</span>
      {input}
    </label>
  );
  const int = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || min)));

  return (
    <section className={cn('rounded-[var(--radius-card)] border border-line bg-white', compact ? 'p-4' : 'p-5 sm:p-6')} aria-labelledby="calc-title">
      <div className="flex items-center gap-2">
        <Calculator className="size-5 text-madder-600" aria-hidden="true" />
        <h2 id="calc-title" className="font-sans text-base font-bold">How much fabric do I need?</h2>
      </div>

      <div role="tablist" aria-label="What are you making?" className="mt-4 inline-flex rounded-lg bg-cream-200 p-1 text-sm font-semibold">
        {(['garment', 'curtains', 'cushions'] as Mode[]).map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={cn('rounded-md px-3 py-1.5 capitalize', mode === m ? 'bg-white text-neel-800 shadow-sm' : 'text-muted')}>
            {m === 'garment' ? 'Clothing' : m}
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {mode === 'garment' && (
          <>
            {field('Garment', (
              <select className={numberInput} value={garment} onChange={(e) => setGarment(e.target.value as GarmentPreset)}>
                {(Object.keys(GARMENT_TABLE) as GarmentPreset[]).map((g) => <option key={g} value={g}>{GARMENT_TABLE[g].label}</option>)}
              </select>
            ))}
            {field('Size', (
              <select className={numberInput} value={size} onChange={(e) => setSize(e.target.value as GarmentSize)}>
                {(Object.keys(SIZE_FACTOR) as GarmentSize[]).map((s) => <option key={s}>{s}</option>)}
              </select>
            ))}
            {field('How many pieces', <input type="number" min={1} max={500} className={numberInput} value={quantity} onChange={(e) => setQuantity(int(e.target.value, 1, 500))} />)}
          </>
        )}
        {mode === 'curtains' && (
          <>
            {field('Window width (cm)', <input type="number" min={30} max={1000} className={numberInput} value={windowCm} onChange={(e) => setWindowCm(int(e.target.value, 30, 1000))} />)}
            {field('Drop / height (cm)', <input type="number" min={30} max={600} className={numberInput} value={dropCm} onChange={(e) => setDropCm(int(e.target.value, 30, 600))} />)}
            {field('Number of windows', <input type="number" min={1} max={50} className={numberInput} value={windows} onChange={(e) => setWindows(int(e.target.value, 1, 50))} />)}
          </>
        )}
        {mode === 'cushions' && (
          <>
            {field('Cushion size (cm, square)', <input type="number" min={20} max={100} className={numberInput} value={cushionCm} onChange={(e) => setCushionCm(int(e.target.value, 20, 100))} />)}
            {field('Number of covers', <input type="number" min={1} max={200} className={numberInput} value={cushions} onChange={(e) => setCushions(int(e.target.value, 1, 200))} />)}
          </>
        )}
        {field(`Fabric width (inches)${widthInches ? ' · from this fabric' : ''}`, (
          <input type="number" min={20} max={200} className={numberInput} value={width} onChange={(e) => setWidth(int(e.target.value, 20, 200))} />
        ))}
      </div>

      {mode !== 'cushions' && (
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={patternMatch} onChange={(e) => setPatternMatch(e.target.checked)} className="size-4 accent-neel-800" /> Match prints / stripes (+10%)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={shrinkage} onChange={(e) => setShrinkage(e.target.checked)} className="size-4 accent-neel-800" /> Allow for shrinkage (+5%)</label>
        </div>
      )}

      <div className="mt-5 rounded-xl bg-neel-50 p-4" aria-live="polite">
        {result.error ? (
          <p className="text-sm text-madder-700">{result.error}</p>
        ) : result.estimate ? (
          <>
            <p className="text-sm text-neel-900">Estimated fabric needed</p>
            <p className="font-display text-3xl font-semibold text-neel-900">{result.estimate.metres} m</p>
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer font-semibold text-neel-800">Show the working</summary>
              <ul className="mt-2 space-y-1">
                {result.estimate.lines.map((l, i) => (
                  <li key={i} className="flex justify-between gap-4"><span className="text-muted">{l.label}</span><span className="font-semibold tabular-nums">{l.value}</span></li>
                ))}
              </ul>
            </details>
            {onUse && <Button size="sm" className="mt-3" onClick={() => onUse(result.estimate!.metres)}>Use {result.estimate.metres} m</Button>}
          </>
        ) : null}
      </div>
      <p className="mt-3 flex gap-1.5 text-xs text-muted">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        An estimate based on standard tailoring allowances for an adult medium size. Patterns, flare and styling change requirements, so check with your tailor before ordering.
      </p>
    </section>
  );
}
