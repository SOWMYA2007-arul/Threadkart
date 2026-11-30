import { useId, useState, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from 'react';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';
import { cn } from '../../lib/cn';

const control =
  'block w-full rounded-lg border bg-white px-3.5 text-[15px] text-ink placeholder:text-muted/70 transition-colors focus:outline-none focus:ring-3 focus:ring-neel-100 disabled:bg-cream-200';

interface FieldProps {
  label: string;
  error?: string;
  hint?: ReactNode;
  optional?: boolean;
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string; className: string }) => ReactNode;
}

/** Accessible label + control + hint/error wiring. Errors are announced to screen readers. */
export function Field({ label, error, hint, optional, children }: FieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="flex items-baseline justify-between text-sm font-semibold text-ink">
        {label}
        {optional && <span className="text-xs font-normal text-muted">Optional</span>}
      </label>
      {children({
        id,
        'aria-invalid': Boolean(error),
        'aria-describedby': describedBy,
        className: cn(control, error ? 'border-madder-500 focus:border-madder-500' : 'border-line focus:border-neel-400'),
      })}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-madder-700">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> };

export function TextField({ label, error, hint, optional, className, ...input }: InputProps & Omit<FieldProps, 'children'>) {
  return (
    <Field label={label} error={error} hint={hint} optional={optional}>
      {(p) => <input {...p} {...input} className={cn(p.className, 'h-11', className)} />}
    </Field>
  );
}

export function PasswordField({ label, error, hint, className, ...input }: InputProps & Omit<FieldProps, 'children' | 'optional'>) {
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} error={error} hint={hint}>
      {(p) => (
        <div className="relative">
          <input {...p} {...input} type={visible ? 'text' : 'password'} className={cn(p.className, 'h-11 pr-11', className)} />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted hover:text-neel-800"
            aria-label={visible ? 'Hide password' : 'Show password'}
            aria-pressed={visible}
          >
            {visible ? <EyeOff className="size-4.5" /> : <Eye className="size-4.5" />}
          </button>
        </div>
      )}
    </Field>
  );
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { ref?: Ref<HTMLSelectElement> };

export function SelectField({ label, error, hint, optional, children, className, ...select }: SelectProps & Omit<FieldProps, 'children'>) {
  return (
    <Field label={label} error={error} hint={hint} optional={optional}>
      {(p) => (
        <div className="relative">
          <select {...p} {...select} className={cn(p.className, 'h-11 appearance-none pr-10', className)}>
            {children}
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4.5 -translate-y-1/2 text-muted" aria-hidden="true" />
        </div>
      )}
    </Field>
  );
}
