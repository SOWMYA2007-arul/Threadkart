import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { BadgeCheck, Factory, LineChart, Package } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import type { z } from 'zod';
import { registerCustomerSchema, registerSellerSchema, SELLER_TYPES } from '@threadkart/shared';
import { AuthLayout } from '../../../components/layout/Layouts';
import { Button } from '../../../components/ui/Button';
import { Alert } from '../../../components/ui/Feedback';
import { PasswordField, SelectField, TextField } from '../../../components/ui/Field';
import { PasswordStrength } from '../../../components/ui/PasswordStrength';
import { toast } from '../../../components/ui/Toaster';
import { applyServerErrors } from '../../../lib/forms';
import { useAuth } from '../AuthProvider';

type CustomerForm = z.input<typeof registerCustomerSchema>;
type SellerForm = z.input<typeof registerSellerSchema>;

export function RegisterPage() {
  const { register: signUp } = useAuth();
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, watch, formState } = useForm<CustomerForm, unknown, z.output<typeof registerCustomerSchema>>({
    resolver: zodResolver(registerCustomerSchema),
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await signUp(values);
      toast.success('Account created. Check your inbox to verify your email.');
      navigate('/account', { replace: true });
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['fullName', 'email', 'password', 'phone']));
    }
  });

  const e = formState.errors;
  return (
    <AuthLayout title="Create your account" subtitle={<>Already have one? <Link to="/login" className="font-semibold text-neel-800 hover:underline">Sign in</Link></>}>
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {formError && <Alert tone="error">{formError}</Alert>}
        <TextField label="Full name" autoComplete="name" error={e.fullName?.message} {...register('fullName')} />
        <TextField label="Email" type="email" autoComplete="email" error={e.email?.message} {...register('email')} />
        <TextField label="Mobile number" type="tel" autoComplete="tel" optional placeholder="98765 43210" hint="For delivery updates only." error={e.phone?.message} {...register('phone')} />
        <div>
          <PasswordField label="Password" autoComplete="new-password" hint="At least 10 characters with a letter and a number." error={e.password?.message} {...register('password')} />
          <PasswordStrength value={watch('password') ?? ''} />
        </div>
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>Create account</Button>
        <p className="text-center text-xs text-muted">By creating an account you agree to ThreadKart’s terms and privacy policy.</p>
      </form>
    </AuthLayout>
  );
}

export function SellerRegisterPage() {
  const { registerSeller } = useAuth();
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, watch, formState } = useForm<SellerForm, unknown, z.output<typeof registerSellerSchema>>({
    resolver: zodResolver(registerSellerSchema),
    defaultValues: { sellerType: undefined },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await registerSeller(values);
      toast.success('Seller account created. Your business is now awaiting approval.');
      navigate('/seller', { replace: true });
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['fullName', 'email', 'password', 'phone', 'businessName', 'sellerType', 'gstin']));
    }
  });

  const e = formState.errors;
  const label = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();
  return (
    <AuthLayout
      title="Sell on ThreadKart"
      subtitle={<>Register your textile business. Already selling? <Link to="/login" className="font-semibold text-neel-800 hover:underline">Sign in</Link></>}
      aside={
        <>
          <p className="font-display text-4xl leading-tight">Reach buyers who know their fabric.</p>
          <ul className="space-y-4 text-cream/85">
            {[
              [Factory, 'Built for mills, weavers and traders: per-metre pricing, MOQs and wholesale tiers'],
              [Package, 'Offer swatches so buyers can feel the fabric before bulk orders'],
              [LineChart, 'See what buyers are searching for, including what nobody stocks yet'],
              [BadgeCheck, 'Every seller is verified before listing'],
            ].map(([Icon, text], i) => {
              const I = Icon as typeof Factory;
              return (
                <li key={i} className="flex gap-3"><I className="mt-0.5 size-5 shrink-0 text-haldi-400" /> {text as string}</li>
              );
            })}
          </ul>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-5">
        {formError && <Alert tone="error">{formError}</Alert>}
        <fieldset className="space-y-5">
          <legend className="mb-3 text-xs font-bold tracking-wider text-muted uppercase">Business</legend>
          <TextField label="Business name" autoComplete="organization" error={e.businessName?.message} {...register('businessName')} />
          <SelectField label="Business type" error={e.sellerType?.message} defaultValue="" {...register('sellerType')}>
            <option value="" disabled>Choose one</option>
            {SELLER_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}
          </SelectField>
          <TextField label="GSTIN" optional placeholder="24ABCDE1234F1Z5" hint="Needed before approval for wholesale invoicing. You can add it later." error={e.gstin?.message} {...register('gstin')} />
        </fieldset>
        <fieldset className="space-y-5 border-t border-line pt-6">
          <legend className="mb-3 text-xs font-bold tracking-wider text-muted uppercase">Account owner</legend>
          <TextField label="Full name" autoComplete="name" error={e.fullName?.message} {...register('fullName')} />
          <TextField label="Work email" type="email" autoComplete="email" error={e.email?.message} {...register('email')} />
          <TextField label="Mobile number" type="tel" optional error={e.phone?.message} {...register('phone')} />
          <div>
            <PasswordField label="Password" autoComplete="new-password" error={e.password?.message} {...register('password')} />
            <PasswordStrength value={watch('password') ?? ''} />
          </div>
        </fieldset>
        <Button type="submit" className="w-full" size="lg" loading={formState.isSubmitting}>Register business</Button>
        <p className="text-center text-xs text-muted">Next, an admin reviews your details. You can set up your profile while you wait.</p>
      </form>
    </AuthLayout>
  );
}
