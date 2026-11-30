import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { UserRole } from '@threadkart/shared';
import { PageLoader } from '../../components/ui/Spinner';
import { ForbiddenPage } from '../../pages/StatusPages';
import { homeFor, useAuth } from './AuthProvider';

/**
 * Client-side route guard: a UX convenience only. Real enforcement is the server's
 * requireRole middleware; hiding a page here never grants or removes access to data.
 */
export function RequireAuth({ roles, children }: { roles?: UserRole[]; children: ReactNode }) {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <PageLoader />;
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (roles && !roles.includes(user.role)) return <ForbiddenPage />;
  return <>{children}</>;
}

/**
 * Login/register pages redirect signed-in users to ?next= (e.g. the product they were adding to cart),
 * else their dashboard. This also runs the moment sign-in succeeds, so it must honour ?next= itself.
 */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <PageLoader />;
  if (user) return <Navigate to={safeNext(new URLSearchParams(location.search).get('next')) ?? homeFor(user)} replace />;
  return <>{children}</>;
}

/** Accept only same-site relative paths for ?next= (prevents open redirects). */
export function safeNext(raw: string | null): string | null {
  if (!raw) return null;
  return raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') ? raw : null;
}
