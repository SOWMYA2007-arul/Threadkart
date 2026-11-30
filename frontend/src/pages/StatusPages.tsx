import { Compass, Lock, Hammer, RefreshCw } from 'lucide-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { ButtonLink } from '../components/ui/Button';
import { EmptyState } from '../components/ui/Feedback';

export function NotFoundPage() {
  return (
    <EmptyState icon={<Compass className="size-6" />} title="This page has frayed away" action={<ButtonLink to="/">Back to home</ButtonLink>}>
      We couldn’t find what you were looking for.
    </EmptyState>
  );
}

export function ForbiddenPage() {
  return (
    <EmptyState icon={<Lock className="size-6" />} title="You don’t have access here" action={<ButtonLink to="/" variant="secondary">Go home</ButtonLink>}>
      This area is for a different type of account.
    </EmptyState>
  );
}

/** Placeholder for routes whose feature lands in a later phase. Honest about what's not built yet. */
export function ComingSoonPage({ title, phase, children }: { title: string; phase: number; children?: React.ReactNode }) {
  return (
    <EmptyState icon={<Hammer className="size-6" />} title={title} action={<ButtonLink to="/" variant="secondary">Back to home</ButtonLink>}>
      {children ?? 'This part of ThreadKart is being built.'} <span className="mt-3 block text-xs font-bold tracking-wider text-madder-700 uppercase">Arrives in Phase {phase}</span>
    </EmptyState>
  );
}

/** Shown instead of a blank page or a stack trace if a page crashes. */
export function RouteErrorPage() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  if (import.meta.env.DEV) console.error(error);
  return (
    <div className="flex min-h-[70vh] items-center justify-center bg-cream px-4">
      <div className="max-w-md text-center">
        <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-madder-50 text-madder-700"><RefreshCw className="size-7" /></span>
        <h1 className="mt-5 text-3xl font-semibold">Something went wrong on this page</h1>
        <p className="mt-2 text-muted">Please reload. If it keeps happening, go back to the home page; your cart and orders are safe.</p>
        <div className="mt-6 flex justify-center gap-3">
          <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-neel-800 px-4 py-2.5 text-sm font-semibold text-cream hover:bg-neel-900">Reload</button>
          <a href="/" className="rounded-lg border border-line bg-white px-4 py-2.5 text-sm font-semibold hover:bg-cream">Home</a>
        </div>
      </div>
    </div>
  );
}
