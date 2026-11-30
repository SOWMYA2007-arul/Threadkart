import { cn } from '../../lib/cn';

/**
 * Lightweight guidance, not a guarantee. The real rules are enforced by the shared
 * zod schema on both client and server.
 */
export function scorePassword(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= 10) s++;
  if (pw.length >= 14) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  if (pw.length < 10) s = Math.min(s, 1);
  return s as 0 | 1 | 2 | 3 | 4;
}

const labels = ['', 'Too weak', 'Fair', 'Good', 'Strong'];
const colors = ['bg-line', 'bg-madder-500', 'bg-haldi-500', 'bg-neel-400', 'bg-leaf-600'];

export function PasswordStrength({ value }: { value: string }) {
  const score = scorePassword(value);
  if (!value) return null;
  return (
    <div className="mt-2" aria-live="polite">
      <div className="flex gap-1" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={cn('h-1.5 flex-1 rounded-full', i <= score ? colors[score] : 'bg-line')} />
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">Strength: {labels[score]}</p>
    </div>
  );
}
