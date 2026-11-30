import { useEffect } from 'react';
import { X } from 'lucide-react';
import { create } from 'zustand';
import { cn } from '../../lib/cn';

interface Toast {
  id: number;
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface ToastState {
  toasts: Toast[];
  push: (tone: Toast['tone'], message: string) => void;
  dismiss: (id: number) => void;
}

let seq = 0;
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (tone, message) => set((s) => ({ toasts: [...s.toasts.slice(-3), { id: ++seq, tone, message }] })),
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  success: (m: string) => useToasts.getState().push('success', m),
  error: (m: string) => useToasts.getState().push('error', m),
  info: (m: string) => useToasts.getState().push('info', m),
};

function ToastItem({ t }: { t: Toast }) {
  const dismiss = useToasts((s) => s.dismiss);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(t.id), 5000);
    return () => clearTimeout(timer);
  }, [t.id, dismiss]);
  return (
    <div
      role={t.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-auto flex items-start gap-3 rounded-xl border bg-white px-4 py-3 text-sm shadow-[var(--shadow-card)]',
        t.tone === 'success' && 'border-leaf-600/30',
        t.tone === 'error' && 'border-madder-100',
        t.tone === 'info' && 'border-neel-100',
      )}
    >
      <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', t.tone === 'success' ? 'bg-leaf-600' : t.tone === 'error' ? 'bg-madder-600' : 'bg-neel-600')} />
      <p className="flex-1 text-ink">{t.message}</p>
      <button onClick={() => dismiss(t.id)} className="text-muted hover:text-ink" aria-label="Dismiss notification">
        <X className="size-4" />
      </button>
    </div>
  );
}

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 print:hidden flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-4 sm:items-end">
      {toasts.map((t) => (
        <div key={t.id} className="w-full max-w-sm">
          <ToastItem t={t} />
        </div>
      ))}
    </div>
  );
}
