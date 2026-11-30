import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { loginSchema, type LoginInput } from '@threadkart/shared';
import { AuthLayout } from '../../../components/layout/Layouts';
import { Button } from '../../../components/ui/Button';
import { Alert } from '../../../components/ui/Feedback';
import { PasswordField, TextField } from '../../../components/ui/Field';
import { toast } from '../../../components/ui/Toaster';
import { applyServerErrors } from '../../../lib/forms';
import { homeFor, useAuth } from '../AuthProvider';
import { safeNext } from '../guards';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const user = await login(values);
      toast.success(`Welcome back, ${user.fullName.split(' ')[0]}!`);
      navigate(safeNext(params.get('next')) ?? homeFor(user), { replace: true });
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['email', 'password']));
    }
  });

  return (
    <AuthLayout title="Sign in" subtitle={<>New to ThreadKart? <Link to="/register" className="font-semibold text-neel-800 underline-offset-4 hover:underline">Create an account</Link></>}>
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {params.get('reason') === 'expired' && <Alert tone="warning">Your session ended. Please sign in again.</Alert>}
        {formError && <Alert tone="error">{formError}</Alert>}
        <TextField label="Email" type="email" autoComplete="email" error={formState.errors.email?.message} {...register('email')} />
        <PasswordField label="Password" autoComplete="current-password" error={formState.errors.password?.message} {...register('password')} />
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm font-semibold text-neel-800 hover:underline">Forgot password?</Link>
        </div>
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>Sign in</Button>
      </form>
      <p className="mt-8 rounded-xl bg-white p-4 text-sm text-muted ring-1 ring-line">
        Selling fabric? <Link to="/sell" className="font-semibold text-neel-800 hover:underline">Register your business</Link> to list products and reach buyers across India.
      </p>
    </AuthLayout>
  );
}
