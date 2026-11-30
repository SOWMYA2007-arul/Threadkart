import type { ReactNode } from 'react';
import { Outlet, Link, NavLink } from 'react-router';
import { KeyRound, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Logo } from '../brand/Logo';
import { SiteHeader } from './SiteHeader';
import { CompareTray } from '../../features/catalogue/components/CompareTray';
import { useCompareStore } from '../../features/catalogue/stores';
import { AssistantLauncher } from '../../features/assistant/AssistantLauncher';

export function SiteFooter() {
  return (
    <footer className="mt-24 bg-neel-900 text-cream/80">
      <div className="selvedge h-1.5" aria-hidden="true" />
      <div className="mx-auto grid max-w-7xl gap-10 px-6 py-14 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-4">
          <Logo light />
          <p className="max-w-xs text-sm leading-relaxed">A marketplace for clothing and fabric, from a single kurti or swatch to a hundred-metre wholesale order, direct from the people who make it.</p>
        </div>
        {[
          { title: 'Shop', links: [['Discover collections', '/collections'], ['Search by photo', '/image-search'], ['AI assistant', '/assistant'], ['Metre calculator', '/tools/metre-calculator']] },
          { title: 'Sell', links: [['Become a seller', '/sell'], ['Seller dashboard', '/seller'], ['Wholesale & MOQ', '/sell']] },
          { title: 'Help', links: [['Track an order', '/account'], ['Returns', '/help/returns'], ['Contact', '/help/contact']] },
        ].map((col) => (
          <div key={col.title}>
            <h3 className="font-sans text-sm font-bold tracking-wide text-cream uppercase">{col.title}</h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              {col.links.map(([label, to]) => (
                <li key={label}><Link to={to!} className="hover:text-haldi-400">{label}</Link></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10 py-5 text-center text-xs text-cream/50">© {new Date().getFullYear()} ThreadKart. Student portfolio project, not a live store.</div>
    </footer>
  );
}

export function PublicLayout() {
  const comparing = useCompareStore((s) => s.items.length > 0);
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2">Skip to content</a>
      <SiteHeader />
      <main id="main" className="flex-1">
        <Outlet />
      </main>
      <SiteFooter />
      {/* leave room so the floating compare tray never hides the footer */}
      {comparing && <div className="h-18" aria-hidden="true" />}
      <CompareTray />
      <AssistantLauncher />
    </div>
  );
}

/** Split screen: woven brand panel + form. The panel collapses on small screens. */
export function AuthLayout({ title, subtitle, children, aside }: { title: string; subtitle?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="weave relative hidden overflow-hidden bg-neel-800 p-12 text-cream lg:flex lg:flex-col">
        <Logo light />
        <div className="mt-auto max-w-md space-y-6">
          {aside ?? (
            <>
              <p className="font-display text-4xl leading-tight">“Every fabric has a maker. We just shorten the distance.”</p>
              <ul className="space-y-2 text-cream/80">
                <li>• Buy by the metre, or by the bolt at wholesale tiers</li>
                <li>• Order a swatch before you commit to bulk</li>
                <li>• Find clothes or fabric from a photo</li>
              </ul>
            </>
          )}
        </div>
        <div className="selvedge absolute inset-x-0 bottom-0 h-2" aria-hidden="true" />
      </aside>
      <main id="main" className="flex flex-col px-5 py-8 sm:px-10">
        <div className="lg:hidden"><Logo /></div>
        <div className="mx-auto my-auto w-full max-w-md py-10">
          <h1 className="text-3xl font-semibold sm:text-4xl">{title}</h1>
          {subtitle && <p className="mt-2 text-muted">{subtitle}</p>}
          <div className="mt-8">{children}</div>
        </div>
      </main>
    </div>
  );
}

export interface DashNavItem {
  to: string;
  label: string;
  Icon: LucideIcon;
  /** Phase in which the item becomes available; shown as "Soon". */
  comingIn?: number;
  end?: boolean;
}

export function DashboardLayout({ area, nav }: { area: string; nav: DashNavItem[] }) {
  return (
    <div className="min-h-screen bg-cream">
      <SiteHeader />
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:py-10">
        <aside className="lg:w-60 lg:shrink-0">
          <p className="px-3 text-xs font-bold tracking-wider text-muted uppercase">{area}</p>
          <nav className="mt-3 flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible" aria-label={`${area} navigation`}>
            {nav.map(({ to, label, Icon, comingIn, end }) =>
              comingIn ? (
                <span key={to} className="flex shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-muted/70" aria-disabled="true">
                  <Icon className="size-4.5" /> {label}
                  <span className="ml-auto rounded bg-cream-200 px-1.5 py-0.5 text-[10px] font-bold">P{comingIn}</span>
                </span>
              ) : (
                <NavLink key={to} to={to} end={end} className={({ isActive }) => cn('flex shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold', isActive ? 'bg-neel-800 text-cream' : 'text-ink hover:bg-white')}>
                  <Icon className="size-4.5" /> {label}
                </NavLink>
              ),
            )}
            <span className="my-2 hidden border-t border-cream-200 lg:block" aria-hidden="true" />
            <NavLink to="/account" className={({ isActive }) => cn('flex shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold', isActive ? 'bg-neel-800 text-cream' : 'text-ink hover:bg-white')}>
              <KeyRound className="size-4.5" /> Profile &amp; password
            </NavLink>
          </nav>
        </aside>
        <main id="main" className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
