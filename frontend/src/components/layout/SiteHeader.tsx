import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Camera, ChevronDown, KeyRound, LogOut, Menu, Package, Search, Store, User, X } from 'lucide-react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { cn } from '../../lib/cn';
import { homeFor, useAuth } from '../../features/auth/AuthProvider';
import { Logo } from '../brand/Logo';
import { ButtonLink } from '../ui/Button';
import { toast } from '../ui/Toaster';
import { buildNav, FALLBACK_NAV, type NavItem } from './navigation';
import { useCategories } from '../../features/catalogue/api';
import { CartAndWishlistLinks, NotificationBell } from '../../features/commerce/components/HeaderWidgets';

const navLink = ({ isActive }: { isActive: boolean }) =>
  cn('block rounded-md px-3 py-2.5 text-sm font-medium whitespace-nowrap hover:bg-neel-50', isActive ? 'text-neel-800' : 'text-ink/80');

/** "Fabrics" dropdown on desktop; a plain nested list in the mobile menu. */
function FabricsMenu({ items }: { items: NavItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <li ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="hidden items-center gap-1 rounded-md px-3 py-2.5 text-sm font-semibold text-ink/80 hover:bg-neel-50 lg:flex"
      >
        Fabrics by the metre <ChevronDown className={cn('size-4 transition', open && 'rotate-180')} aria-hidden="true" />
      </button>
      <p className="px-3 pt-3 pb-1 text-xs font-bold tracking-wide text-muted uppercase lg:hidden">Fabrics by the metre</p>
      <ul className={cn('lg:absolute lg:top-full lg:right-0 lg:z-40 lg:mt-1 lg:w-60 lg:rounded-xl lg:border lg:border-line lg:bg-white lg:p-2 lg:shadow-lg', open ? 'lg:block' : 'lg:hidden')}>
        {items.map((c) => (
          <li key={c.slug}><NavLink to={`/c/${c.slug}`} className={navLink}>{c.label}</NavLink></li>
        ))}
      </ul>
    </li>
  );
}

function SearchBar({ className }: { className?: string }) {
  const id = useId(); // the header renders a desktop and a mobile search box: ids must differ
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    navigate(term ? `/search?q=${encodeURIComponent(term)}` : '/search');
  };
  return (
    <form role="search" onSubmit={submit} className={cn('relative flex-1', className)}>
      <label htmlFor={id} className="sr-only">Search products</label>
      <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4.5 -translate-y-1/2 text-muted" aria-hidden="true" />
      <input
        id={id}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search sarees, kurtis, lehengas, cotton fabric…"
        className="h-11 w-full rounded-full border border-line bg-white pr-12 pl-10 text-[15px] placeholder:text-muted/70 focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none"
      />
      <Link
        to="/image-search"
        className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-neel-800 hover:bg-neel-50"
        aria-label="Search with a photo of a fabric"
        title="Search with a photo"
      >
        <Camera className="size-4.5" />
      </Link>
    </form>
  );
}

function AccountMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!user) {
    return (
      <div className="flex items-center gap-2">
        <ButtonLink to="/login" variant="ghost" size="sm" className="whitespace-nowrap">Sign in</ButtonLink>
        <span className="hidden sm:block"><ButtonLink to="/register" size="sm" className="whitespace-nowrap">Create account</ButtonLink></span>
      </div>
    );
  }

  const first = user.fullName.split(' ')[0];
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex h-10 items-center gap-2 rounded-full border border-line bg-white pr-3 pl-1 text-sm font-semibold hover:border-neel-200"
      >
        <span className="flex size-8 items-center justify-center rounded-full bg-neel-800 text-cream">{first?.[0]?.toUpperCase()}</span>
        <span className="hidden max-w-28 truncate md:inline">{first}</span>
        <ChevronDown className="size-4 text-muted" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-60 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-[var(--shadow-card)]">
          <div className="border-b border-line px-4 pt-1.5 pb-3">
            <p className="truncate font-semibold">{user.fullName}</p>
            <p className="truncate text-xs text-muted">{user.email}</p>
          </div>
          {[
            ...(user.role === 'CUSTOMER'
              ? [{ to: '/account/orders', label: 'My orders', Icon: Package }]
              : [{ to: homeFor(user), label: user.role === 'SELLER' ? 'Seller dashboard' : 'Admin console', Icon: user.role === 'SELLER' ? Store : User }]),
            { to: '/account', label: 'Profile & password', Icon: KeyRound },
          ].map(({ to, label, Icon }) => (
            <Link key={to} role="menuitem" to={to} onClick={() => setOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-cream">
              <Icon className="size-4 text-muted" /> {label}
            </Link>
          ))}
          <button
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              await logout();
              toast.info('You have been signed out.');
              navigate('/');
            }}
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-madder-700 hover:bg-madder-50"
          >
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function SiteHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { data: categories } = useCategories();
  // Live categories from the API; a static list only while loading or if the API is down.
  const nav = categories ? buildNav(categories) : FALLBACK_NAV;
  const location = useLocation();
  useEffect(() => setMobileOpen(false), [location.pathname]);

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-cream/95 backdrop-blur">
      <div className="selvedge h-1" aria-hidden="true" />
      <div className="mx-auto flex h-18 max-w-7xl items-center gap-4 px-4 sm:px-6 lg:gap-8">
        <button className="-ml-1 p-1 text-ink lg:hidden" onClick={() => setMobileOpen((o) => !o)} aria-label={mobileOpen ? 'Close menu' : 'Open menu'} aria-expanded={mobileOpen}>
          {mobileOpen ? <X className="size-6" /> : <Menu className="size-6" />}
        </button>
        <Logo />
        <SearchBar className="hidden md:block" />
        <nav className="ml-auto flex items-center gap-1 sm:gap-2" aria-label="Account">
          <Link to="/sell" className="hidden items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-neel-800 hover:bg-neel-50 xl:flex">
            <Store className="size-4" /> Sell on ThreadKart
          </Link>
          <NotificationBell />
          <CartAndWishlistLinks />
          <AccountMenu />
        </nav>
      </div>
      <div className="px-4 pb-3 md:hidden"><SearchBar /></div>
      <nav aria-label="Categories" className={cn('border-t border-line bg-white/60', mobileOpen ? 'block' : 'hidden lg:block')}>
        <ul className="mx-auto flex max-w-7xl flex-col gap-0 px-4 py-2 sm:px-6 lg:flex-row lg:items-center lg:gap-1 lg:py-0">
          <li>
            <NavLink to="/collections" className="block rounded-md px-3 py-2.5 text-sm font-bold text-madder-700 hover:bg-madder-50">Discover collections</NavLink>
          </li>
          {nav.clothing.map((c) => (
            <li key={c.slug}>
              <NavLink to={`/c/${c.slug}`} className={navLink}>{c.label}</NavLink>
            </li>
          ))}
          {nav.fabrics.length > 0 && <FabricsMenu items={nav.fabrics} />}
          <li className="lg:hidden">
            <Link to="/sell" className="block rounded-md px-3 py-2.5 text-sm font-semibold text-neel-800">Sell on ThreadKart</Link>
          </li>
        </ul>
      </nav>
    </header>
  );
}
