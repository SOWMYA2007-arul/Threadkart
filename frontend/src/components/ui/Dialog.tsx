import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** Accessible modal: native <dialog> gives focus trapping and Escape handling for free. */
export function Dialog({ open, onClose, title, children, dismissible = true, wide = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; dismissible?: boolean; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      className={`m-auto ${wide ? 'w-[min(94vw,48rem)]' : 'w-[min(92vw,30rem)]'} max-h-[90vh] rounded-2xl bg-white p-0 text-ink shadow-2xl backdrop:bg-ink/50`}
      aria-labelledby="dialog-title"
    >
      {open && (
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 id="dialog-title" className="text-xl font-semibold">{title}</h2>
            {dismissible && <button onClick={onClose} aria-label="Close" className="rounded p-1 text-muted hover:text-ink"><X className="size-5" /></button>}
          </div>
          <div className="mt-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}
