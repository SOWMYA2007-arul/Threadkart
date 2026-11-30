import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { MapPin, Package, ShieldCheck } from 'lucide-react';
import type { z } from 'zod';
import { changePasswordSchema, updateProfileSchema, type AuthUser, type ChangePasswordInput } from '@threadkart/shared';
import { Button, ButtonLink } from '../../components/ui/Button';
import { AddressBook } from '../commerce/components/AddressBook';
import { Alert, Badge, Card } from '../../components/ui/Feedback';
import { PasswordField, TextField } from '../../components/ui/Field';
import { PasswordStrength } from '../../components/ui/PasswordStrength';
import { toast } from '../../components/ui/Toaster';
import { api } from '../../lib/api';
import { applyServerErrors } from '../../lib/forms';
import { useAuth } from '../auth/AuthProvider';

function VerifyBanner() {
  const resend = useMutation({
    mutationFn: () => api('/auth/verify-email/resend', { method: 'POST' }),
    onSuccess: () => toast.success('Verification email sent.'),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Alert
      tone="warning"
      title="Please verify your email"
      action={<Button size="sm" variant="secondary" loading={resend.isPending} onClick={() => resend.mutate()}>Resend email</Button>}
    >
      You’ll need a verified email before placing orders.
    </Alert>
  );
}

function ProfileForm({ user }: { user: AuthUser }) {
  const { setUser } = useAuth();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState, reset } = useForm<z.input<typeof updateProfileSchema>>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: { fullName: user.fullName, phone: user.phone ?? '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const res = await api<{ user: AuthUser }>('/users/me', { method: 'PATCH', body: values });
      setUser(res.user);
      reset({ fullName: res.user.fullName, phone: res.user.phone ?? '' });
      toast.success('Profile saved.');
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['fullName', 'phone']));
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {formError && <Alert tone="error">{formError}</Alert>}
      <TextField label="Full name" autoComplete="name" error={formState.errors.fullName?.message} {...register('fullName')} />
      <TextField label="Email" value={user.email} disabled readOnly hint="Contact support to change your email." />
      <TextField label="Mobile number" type="tel" optional error={formState.errors.phone?.message} {...register('phone')} />
      <Button type="submit" loading={formState.isSubmitting} disabled={!formState.isDirty}>Save changes</Button>
    </form>
  );
}

function PasswordForm() {
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState, reset, watch } = useForm<ChangePasswordInput>({ resolver: zodResolver(changePasswordSchema) });
  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const res = await api<{ message: string }>('/users/me/password', { method: 'POST', body: values });
      toast.success(res.message);
      reset();
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['currentPassword', 'newPassword']));
    }
  });
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {formError && <Alert tone="error">{formError}</Alert>}
      <PasswordField label="Current password" autoComplete="current-password" error={formState.errors.currentPassword?.message} {...register('currentPassword')} />
      <div>
        <PasswordField label="New password" autoComplete="new-password" error={formState.errors.newPassword?.message} {...register('newPassword')} />
        <PasswordStrength value={watch('newPassword') ?? ''} />
      </div>
      <Button type="submit" variant="secondary" loading={formState.isSubmitting}>Change password</Button>
      <p className="text-sm text-muted">Changing your password signs you out on all other devices.</p>
    </form>
  );
}

export function AccountPage() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-madder-700">My account</p>
          <h1 className="mt-1 text-4xl font-semibold">Namaste, {user.fullName.split(' ')[0]}</h1>
        </div>
        <div className="flex gap-2">
          <Badge tone="neel">{user.role.charAt(0) + user.role.slice(1).toLowerCase()}</Badge>
          {user.emailVerified ? <Badge tone="leaf">Email verified</Badge> : <Badge tone="haldi">Email not verified</Badge>}
        </div>
      </header>

      {!user.emailVerified && <VerifyBanner />}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-6 sm:p-8">
          <h2 className="text-xl font-semibold">Profile</h2>
          <div className="mt-6"><ProfileForm user={user} /></div>
        </Card>
        <Card className="p-6 sm:p-8">
          <h2 className="flex items-center gap-2 text-xl font-semibold"><ShieldCheck className="size-5 text-neel-800" /> Security</h2>
          <div className="mt-6"><PasswordForm /></div>
        </Card>
      </div>

      {user.role === 'CUSTOMER' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="p-6 sm:p-8">
            <h2 className="flex items-center gap-2 text-xl font-semibold"><Package className="size-5 text-neel-800" /> Orders</h2>
            <p className="mt-2 text-sm text-muted">Track parcels, download invoices, cancel or request returns.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <ButtonLink to="/account/orders" size="sm">View orders</ButtonLink>
              <ButtonLink to="/wishlist" size="sm" variant="secondary">Wishlist</ButtonLink>
            </div>
          </Card>
          <Card className="p-6 sm:p-8">
            <h2 className="flex items-center gap-2 text-xl font-semibold"><MapPin className="size-5 text-neel-800" /> Delivery addresses</h2>
            <div className="mt-4"><AddressBook /></div>
          </Card>
        </div>
      )}
    </div>
  );
}
