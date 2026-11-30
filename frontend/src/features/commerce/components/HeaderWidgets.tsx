import { useEffect, useRef, useState } from 'react';
import { Bell, Heart, ShoppingBag } from 'lucide-react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useAuth } from '../../auth/AuthProvider';
import { useCart, useNotifications } from '../api';

const Count = ({ n }: { n: number }) =>
  n > 0 ? <span className="absolute -top-0.5 -right-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-madder-600 px-1 text-[10px] font-bold text-white">{n > 9 ? '9+' : n}</span> : null;

export function CartAndWishlistLinks() {
  const { user } = useAuth();
  const { data: cart } = useCart();
  if (user && user.role !== 'CUSTOMER') return null;
  const n = cart?.count ?? 0;
  return (
    <>
      <Link to="/wishlist" className="hidden rounded-lg p-2 text-ink hover:bg-neel-50 sm:block" aria-label="Wishlist"><Heart className="size-5" /></Link>
      <Link to="/cart" className="relative rounded-lg p-2 text-ink hover:bg-neel-50" aria-label={`Cart${n ? `, ${n} item${n === 1 ? '' : 's'}` : ''}`}>
        <ShoppingBag className="size-5" />
        <Count n={n} />
      </Link>
    </>
  );
}

const timeAgo = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

export function NotificationBell() {
  const { user } = useAuth();
  const { data } = useNotifications();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  if (!user) return null;
  const unread = data?.unread ?? 0;

  const markAll = async () => {
    await api('/notifications/read', { method: 'POST', body: {} });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
  };

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="relative rounded-lg p-2 text-ink hover:bg-neel-50" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open}>
        <Bell className="size-5" />
        <Count n={unread} />
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-80 overflow-hidden rounded-xl border border-line bg-white shadow-[var(--shadow-card)]">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="font-semibold">Notifications</p>
            {unread > 0 && <button onClick={markAll} className="text-xs font-semibold text-neel-800 hover:underline">Mark all read</button>}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {!data?.items.length && <li className="px-4 py-6 text-center text-sm text-muted">You’re all caught up.</li>}
            {data?.items.map((n) => (
              <li key={n.id} className={cn('border-b border-line last:border-0', !n.readAt && 'bg-neel-50/60')}>
                <Link to={n.link ?? '#'} onClick={() => setOpen(false)} className="block px-4 py-3 hover:bg-cream">
                  <p className="text-sm font-semibold">{n.title}</p>
                  {n.body && <p className="mt-0.5 text-xs text-muted">{n.body}</p>}
                  <p className="mt-1 text-[11px] text-muted">{timeAgo(n.createdAt)}</p>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
