import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import { cn } from '../../lib/cn';

type Tone = 'info' | 'success' | 'warning' | 'error';

const toneStyles: Record<Tone, string> = {
  info: 'border-neel-100 bg-neel-50 text-neel-900',
  success: 'border-leaf-600/20 bg-leaf-50 text-leaf-700',
  warning: 'border-haldi-100 bg-haldi-50 text-haldi-700',
  error: 'border-madder-100 bg-madder-50 text-madder-700',
};
const toneIcon = { info: Info, success: CheckCircle2, warning: TriangleAlert, error: AlertCircle };

export function Alert({ tone = 'info', title, children, className, action }: { tone?: Tone; title?: string; children?: ReactNode; className?: string; action?: ReactNode }) {
  const Icon = toneIcon[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-xl border p-4 text-sm', toneStyles[tone], className)}>
      <Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
      <div className="flex-1 space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-[var(--radius-card)] border border-line bg-white shadow-[var(--shadow-card)]', className)}>{children}</div>;
}

const badgeTones = {
  neutral: 'bg-cream-200 text-ink',
  neel: 'bg-neel-50 text-neel-800',
  madder: 'bg-madder-50 text-madder-700',
  haldi: 'bg-haldi-50 text-haldi-700',
  leaf: 'bg-leaf-50 text-leaf-700',
};

export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof badgeTones; children: ReactNode }) {
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold', badgeTones[tone])}>{children}</span>;
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center">
      {icon && <div className="mb-5 flex size-14 items-center justify-center rounded-2xl bg-neel-50 text-neel-800">{icon}</div>}
      <h2 className="text-2xl font-semibold">{title}</h2>
      {children && <div className="mt-2 text-muted">{children}</div>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
