import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import type { z } from 'zod';
import { addressSchema, INDIAN_STATES, type Address } from '@threadkart/shared';
import { Button } from '../../../components/ui/Button';
import { Alert, Badge } from '../../../components/ui/Feedback';
import { SelectField, TextField } from '../../../components/ui/Field';
import { toast } from '../../../components/ui/Toaster';
import { applyServerErrors } from '../../../lib/forms';
import { cn } from '../../../lib/cn';
import { useAddresses, useAddressMutations } from '../api';

export function AddressForm({ onSaved, onCancel }: { onSaved: (a: Address) => void; onCancel?: () => void }) {
  const { create } = useAddressMutations();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, setError, formState } = useForm<z.input<typeof addressSchema>, unknown, z.output<typeof addressSchema>>({
    resolver: zodResolver(addressSchema),
    defaultValues: { label: 'Home' },
  });
  const e = formState.errors;
  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      onSaved(await create.mutateAsync(values));
    } catch (err) {
      setFormError(applyServerErrors(err, setError, ['recipientName', 'phone', 'line1', 'line2', 'city', 'state', 'postalCode']));
    }
  });
  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-4 sm:grid-cols-2">
      {formError && <Alert tone="error" className="sm:col-span-2">{formError}</Alert>}
      <TextField label="Full name" autoComplete="name" error={e.recipientName?.message} {...register('recipientName')} />
      <TextField label="Mobile number" type="tel" autoComplete="tel" error={e.phone?.message} {...register('phone')} />
      <div className="sm:col-span-2"><TextField label="House / building, street" autoComplete="address-line1" error={e.line1?.message} {...register('line1')} /></div>
      <div className="sm:col-span-2"><TextField label="Area, landmark" optional autoComplete="address-line2" error={e.line2?.message} {...register('line2')} /></div>
      <TextField label="City" autoComplete="address-level2" error={e.city?.message} {...register('city')} />
      <TextField label="PIN code" inputMode="numeric" autoComplete="postal-code" maxLength={6} error={e.postalCode?.message} {...register('postalCode')} />
      <SelectField label="State" defaultValue="" error={e.state?.message} {...register('state')}>
        <option value="" disabled>Choose state</option>
        {INDIAN_STATES.map((s) => <option key={s}>{s}</option>)}
      </SelectField>
      <TextField label="Label" placeholder="Home, Work, Boutique…" error={e.label?.message} {...register('label')} />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" loading={formState.isSubmitting}>Save address</Button>
        {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

export function AddressCard({ a, selected, onSelect, onDelete }: { a: Address; selected?: boolean; onSelect?: () => void; onDelete?: () => void }) {
  const body = (
    <>
      <div className="flex items-center gap-2">
        <span className="font-semibold">{a.recipientName}</span>
        <Badge tone="neutral">{a.label}</Badge>
        {a.isDefault && <Badge tone="neel">Default</Badge>}
      </div>
      <p className="mt-1 text-sm text-muted">{a.line1}{a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.postalCode}</p>
      <p className="text-sm text-muted">{a.phone}</p>
    </>
  );
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border bg-white p-4', selected ? 'border-neel-800 ring-1 ring-neel-800' : 'border-line')}>
      {onSelect ? (
        <label className="flex flex-1 cursor-pointer items-start gap-3">
          <input type="radio" name="address" checked={selected} onChange={onSelect} className="mt-1.5 size-4 accent-neel-800" />
          <span className="flex-1">{body}</span>
        </label>
      ) : (
        <div className="flex-1">{body}</div>
      )}
      {onDelete && (
        <button onClick={onDelete} className="rounded p-1.5 text-muted hover:bg-madder-50 hover:text-madder-700" aria-label={`Delete address for ${a.recipientName}`}>
          <Trash2 className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Address management (account page) or selection (checkout). */
export function AddressBook({ selectedId, onSelect }: { selectedId?: string | null; onSelect?: (id: string) => void }) {
  const { data: addresses, isPending } = useAddresses();
  const { remove } = useAddressMutations();
  const [adding, setAdding] = useState(false);
  if (isPending) return <p className="text-sm text-muted">Loading addresses…</p>;
  const list = addresses ?? [];
  return (
    <div className="space-y-3">
      {list.length === 0 && !adding && (
        <div className="flex items-center gap-3 rounded-xl border border-dashed border-line p-4 text-sm text-muted"><MapPin className="size-5" /> No saved addresses yet.</div>
      )}
      {list.map((a) => (
        <AddressCard
          key={a.id}
          a={a}
          selected={selectedId === a.id}
          onSelect={onSelect ? () => onSelect(a.id) : undefined}
          onDelete={onSelect ? undefined : () => remove.mutate(a.id, { onSuccess: () => toast.info('Address removed') })}
        />
      ))}
      {adding || list.length === 0 ? (
        <div className="rounded-xl border border-line bg-white p-4 sm:p-5">
          <AddressForm
            onSaved={(a) => {
              setAdding(false);
              onSelect?.(a.id);
              toast.success('Address saved');
            }}
            onCancel={list.length ? () => setAdding(false) : undefined}
          />
        </div>
      ) : (
        list.length < 10 && <Button variant="secondary" size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add a new address</Button>
      )}
    </div>
  );
}
