import { GitCompareArrows, X } from 'lucide-react';
import { useLocation } from 'react-router';
import { ButtonLink } from '../../../components/ui/Button';
import { MAX_COMPARE, useCompareStore } from '../stores';

/** Floating tray that appears once a fabric is added to compare. */
export function CompareTray() {
  const { items, remove, clear } = useCompareStore();
  const { pathname } = useLocation();
  if (!items.length || pathname === '/compare') return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.25)] backdrop-blur" role="region" aria-label="Compare tray">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
        <GitCompareArrows className="hidden size-5 text-neel-800 sm:block" aria-hidden="true" />
        <ul className="flex flex-1 gap-2 overflow-x-auto">
          {items.map((i) => (
            <li key={i.id} className="flex shrink-0 items-center gap-2 rounded-lg border border-line bg-cream py-1 pr-1 pl-1">
              {i.image && <img src={i.image} alt="" className="size-8 rounded object-cover" />}
              <span className="max-w-32 truncate text-xs font-semibold">{i.name}</span>
              <button onClick={() => remove(i.id)} className="rounded p-1 text-muted hover:bg-white hover:text-ink" aria-label={`Remove ${i.name} from compare`}><X className="size-3.5" /></button>
            </li>
          ))}
          {Array.from({ length: MAX_COMPARE - items.length }, (_, k) => (
            <li key={k} className="hidden h-10 w-28 shrink-0 rounded-lg border border-dashed border-line sm:block" aria-hidden="true" />
          ))}
        </ul>
        <button onClick={clear} className="hidden text-sm font-semibold text-muted hover:text-ink sm:block">Clear</button>
        <ButtonLink to="/compare" size="sm" className={items.length < 2 ? 'pointer-events-none opacity-60' : ''} aria-disabled={items.length < 2}>
          Compare {items.length}
        </ButtonLink>
      </div>
    </div>
  );
}
