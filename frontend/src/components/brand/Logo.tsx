import { Link } from 'react-router';
import { cn } from '../../lib/cn';

/** Mark: warp threads (cream/haldi) crossed by madder weft, on an indigo tile. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8', className)} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#1F2A5A" />
      <g strokeWidth="3" strokeLinecap="round">
        <path d="M9 9v14" stroke="#FAF6EF" />
        <path d="M16 9v14" stroke="#D99A1E" />
        <path d="M23 9v14" stroke="#FAF6EF" />
        <path d="M7 13h18" stroke="#B5452B" />
        <path d="M7 19h18" stroke="#B5452B" />
      </g>
    </svg>
  );
}

export function Logo({ light = false, className }: { light?: boolean; className?: string }) {
  return (
    <Link to="/" className={cn('inline-flex items-center gap-2.5', className)} aria-label="ThreadKart home">
      <LogoMark />
      <span className={cn('font-display text-[22px] font-semibold tracking-tight', light ? 'text-cream' : 'text-neel-800')}>
        Thread<span className={light ? 'text-haldi-400' : 'text-madder-600'}>Kart</span>
      </span>
    </Link>
  );
}
