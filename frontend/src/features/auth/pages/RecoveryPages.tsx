import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { MailCheck } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { forgotPasswordSchema, passwordSchema, type ForgotPasswordInput } from '@threadkart/shared';
import { AuthLayout } from '../../../components/layout/Layouts';
import { Button, ButtonLink } from '../../../components/ui/Button';
import { Alert } from '../../../components/ui/Feedback';
import { PasswordField, TextField } from '../../../components/ui/Field';
import { PasswordStrength } from '../../../components/ui/PasswordStrength';
import { Spinner } from '../../../components/ui/Spinner';
import { toast } from '../../../components/ui/Toaster';
import { api, ApiError } from '../../../lib/api';
import { applyServerErrors } from '../../../lib/forms';
import { useAuth } from '../AuthProvider';

export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState } = useForm<ForgotPasswordInput>({ resolver: zodResolver(forgotPasswordSchema) });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await api('/auth/forgot-password', { method: 'POST', body: values, auth: false });
      setSentTo(values.email);
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['email']));
    }
  });

  if (sentTo) {
    return (
      <AuthLayout title="Check your inbox">
        <Alert tone="success" title="Reset link sent">
          If an account exists for <strong>{sentTo}</strong>, we’ve emailed a link to reset your password. It expires in 30 minutes.
        </Alert>
        <p className="mt-6 text-sm text-muted">Nothing arrived? Check spam, or <button className="font-semibold text-neel-800 hover:underline" onClick={() => setSentTo(null)}>try another email</button>.</p>
        <ButtonLink to="/login" variant="secondary" className="mt-8 w-full">Back to sign in</ButtonLink>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Forgot your password?" subtitle="Enter your email and we’ll send you a reset link.">
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {formError && <Alert tone="error">{formError}</Alert>}
        <TextField label="Email" type="email" autoComplete="email" error={formState.errors.email?.message} {...register('email')} />
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>Send reset link</Button>
        <p className="text-center text-sm"><Link to="/login" className="font-semibold text-neel-800 hover:underline">Back to sign in</Link></p>
      </form>
    </AuthLayout>
  );
}

const resetForm = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { error: 'Passwords do not match', path: ['confirm'] });

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, watch, formState } = useForm<z.infer<typeof resetForm>>({ resolver: zodResolver(resetForm) });

  const onSubmit = handleSubmit(async ({ password }) => {
    setFormError(null);
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, password }, auth: false });
      toast.success('Password updated. Please sign in.');
      navigate('/login', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOKEN_INVALID') setFormError(err.message);
      else setFormError(applyServerErrors(err, setError, ['password']));
    }
  });

  if (!token) {
    return (
      <AuthLayout title="Link not valid">
        <Alert tone="error">This reset link is incomplete. Request a new one.</Alert>
        <ButtonLink to="/forgot-password" className="mt-6 w-full">Request new link</ButtonLink>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password" subtitle="You’ll be signed out of every device for safety.">
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {formError && (
          <Alert tone="error" action={<Link to="/forgot-password" className="text-sm font-semibold underline">New link</Link>}>
            {formError}
          </Alert>
        )}
        <div>
          <PasswordField label="New password" autoComplete="new-password" error={formState.errors.password?.message} {...register('password')} />
          <PasswordStrength value={watch('password') ?? ''} />
        </div>
        <PasswordField label="Confirm new password" autoComplete="new-password" error={formState.errors.confirm?.message} {...register('confirm')} />
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>Update password</Button>
      </form>
    </AuthLayout>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const { user, setUser } = useAuth();
  const [state, setState] = useState<'working' | 'done' | 'failed'>(token ? 'working' : 'failed');
  const started = useRef(false); // StrictMode runs effects twice in dev; tokens are single-use

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    api('/auth/verify-email', { method: 'POST', body: { token }, auth: false })
      .then(() => setState('done'))
      .catch(() => setState('failed'));
  }, [token]);

  useEffect(() => {
    if (state === 'done' && user && !user.emailVerified) setUser({ ...user, emailVerified: true });
  }, [state, user, setUser]);

  return (
    <AuthLayout title={state === 'done' ? 'Email verified' : state === 'failed' ? 'Verification failed' : 'Verifying…'}>
      {state === 'working' && <Spinner className="size-8 text-neel-800" label="Verifying email" />}
      {state === 'done' && (
        <>
          <div className="flex items-center gap-3 text-leaf-700"><MailCheck className="size-8" /> <p>Thanks! Your email address is confirmed.</p></div>
          <ButtonLink to={user ? '/account' : '/login'} className="mt-8 w-full">{user ? 'Go to my account' : 'Sign in'}</ButtonLink>
        </>
      )}
      {state === 'failed' && (
        <>
          <Alert tone="error">This verification link is invalid, already used, or expired.</Alert>
          <p className="mt-4 text-sm text-muted">Sign in and use “Resend verification email” on your account page to get a new link.</p>
          <ButtonLink to={user ? '/account' : '/login'} variant="secondary" className="mt-6 w-full">{user ? 'My account' : 'Sign in'}</ButtonLink>
        </>
      )}
    </AuthLayout>
  );
}
