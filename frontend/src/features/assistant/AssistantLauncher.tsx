import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Expand, Sparkles, X } from 'lucide-react';
import { Spinner } from '../../components/ui/Spinner';
import { cn } from '../../lib/cn';
import { useCompareStore } from '../catalogue/stores';

const Chat = lazy(() => import('./Chat').then((m) => ({ default: m.Chat })));
const HIDDEN = ['/assistant', '/checkout', '/cart'];

/** Floating "Ask ThreadKart" button with a slide-over chat panel on shop pages. */
export function AssistantLauncher() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const comparing = useCompareStore((s) => s.items.length > 0);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);
  if (HIDDEN.some((p) => pathname.startsWith(p))) return null;

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cn('fixed right-4 z-40 flex', comparing ? 'bottom-24' : 'bottom-4', ' items-center gap-2 rounded-full bg-neel-800 py-3 pr-5 pl-4 font-semibold text-cream shadow-xl hover:bg-neel-900 print:hidden')}
        >
          <Sparkles className="size-5 text-haldi-400" /> Ask ThreadKart
        </button>
      )}
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-ink/30 print:hidden" onClick={() => setOpen(false)}>
          <aside role="dialog" aria-modal="true" aria-label="ThreadKart assistant" onClick={(e) => e.stopPropagation()} className="flex h-full w-full max-w-md flex-col bg-cream shadow-2xl">
            <Suspense fallback={<div className="flex flex-1 items-center justify-center"><Spinner /></div>}>
              <Chat
                compact
                header={
                  <div className="flex shrink-0 items-center gap-2 border-b border-line bg-white px-4 py-3">
                    <Sparkles className="size-5 text-madder-700" />
                    <h2 className="flex-1 font-sans text-base font-bold">ThreadKart assistant</h2>
                    <Link to="/assistant" className="rounded p-1.5 text-muted hover:text-ink" aria-label="Open full page" title="Open full page"><Expand className="size-4" /></Link>
                    <button type="button" onClick={() => setOpen(false)} className="rounded p-1.5 text-muted hover:text-ink" aria-label="Close assistant"><X className="size-5" /></button>
                  </div>
                }
              />
            </Suspense>
          </aside>
        </div>
      )}
    </>
  );
}
