/**
 * Holds the signed-in user for the whole app.
 * On first load it tries a silent refresh (only if a session cookie hint exists),
 * so a page reload keeps the user signed in without storing tokens in localStorage.
 */
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthResponse, AuthUser, LoginInput, RegisterCustomerInput, RegisterSellerInput } from '@threadkart/shared';
import { api, hasSessionHint, refreshSession, setSessionListener, tokenStore } from '../../lib/api';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: AuthUser | null;
  login: (input: LoginInput) => Promise<AuthUser>;
  register: (input: RegisterCustomerInput) => Promise<AuthUser>;
  registerSeller: (input: RegisterSellerInput) => Promise<AuthUser>;
  logout: () => Promise<void>;
  setUser: (u: AuthUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUserState] = useState<AuthUser | null>(null);

  const applySession = useCallback((s: AuthResponse | null) => {
    tokenStore.set(s?.accessToken ?? null);
    setUserState(s?.user ?? null);
    setStatus(s ? 'authenticated' : 'anonymous');
  }, []);

  useEffect(() => {
    setSessionListener(applySession);
    if (hasSessionHint()) void refreshSession();
    else setStatus('anonymous');
    return () => setSessionListener(null);
  }, [applySession]);

  const value = useMemo<AuthContextValue>(() => {
    const start = async (path: string, body: unknown) => {
      const s = await api<AuthResponse>(path, { method: 'POST', body, auth: false });
      applySession(s);
      return s.user;
    };
    return {
      status,
      user,
      login: (input) => start('/auth/login', input),
      register: (input) => start('/auth/register', input),
      registerSeller: (input) => start('/auth/register/seller', input),
      logout: async () => {
        try {
          await api<void>('/auth/logout', { method: 'POST', auth: false, csrf: true });
        } finally {
          applySession(null);
        }
      },
      setUser: (u) => setUserState(u),
    };
  }, [status, user, applySession]);

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const ctx = use(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Where each role lands after signing in. */
export const homeFor = (u: AuthUser) => (u.role === 'ADMIN' ? '/admin' : u.role === 'SELLER' ? '/seller' : '/account');
