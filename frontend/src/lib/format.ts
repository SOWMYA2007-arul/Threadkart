import { UNIT_LABEL, type PriceUnit } from '@threadkart/shared';

const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatINR = (n: number) => (Number.isInteger(n) ? inr0 : inr2).format(n);

export const perUnit = (unit: PriceUnit) => `/${UNIT_LABEL[unit]}`;

export function formatQty(n: number, unit: PriceUnit): string {
  const v = Number(n.toFixed(2));
  if (unit === 'METRE') return `${v} m`;
  return `${v} ${UNIT_LABEL[unit]}${v === 1 ? '' : 's'}`;
}

export const inchesToCm = (inches: number) => Math.round(inches * 2.54);

/** URL slug helper for product links: /p/:id/:slug */
export const productPath = (p: { id: string; slug: string }) => `/p/${p.id}/${p.slug}`;
