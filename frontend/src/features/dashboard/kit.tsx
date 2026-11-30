/** Building blocks shared by the seller and admin dashboards. */
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card } from '../../components/ui/Feedback';
import { cn } from '../../lib/cn';
import { formatINR } from '../../lib/format';

/** Single-series chart hue (indigo, validated: lightness band, chroma floor, ≥3:1 on white). */
export const SERIES = '#4a5bb0';
const GRID = '#ece6db';
const AXIS = '#6b645b';

export function PageHeader({ eyebrow, title, children, actions }: { eyebrow: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-sm font-semibold text-madder-700">{eyebrow}</p>
        <h1 className="mt-1 text-3xl font-semibold sm:text-4xl">{title}</h1>
        {children && <div className="mt-1 text-sm text-muted">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function StatTile({ label, value, sub, highlight }: { label: string; value: ReactNode; sub?: ReactNode; highlight?: boolean }) {
  return (
    <Card className={cn('p-5', highlight && 'ring-2 ring-haldi-400')}>
      <p className="text-sm font-semibold text-muted">{label}</p>
      <p className="mt-2 font-display text-3xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
    </Card>
  );
}

/** Filter chips in one row; `value` null = "All". */
export function Chips<T extends string>({ options, value, onChange, counts, allLabel = 'All' }: { options: readonly { value: T; label: string }[]; value: T | null; onChange: (v: T | null) => void; counts?: Partial<Record<T, number>>; allLabel?: string | null }) {
  const chip = (active: boolean) => cn('rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors', active ? 'border-neel-800 bg-neel-800 text-cream' : 'border-line bg-white hover:border-neel-200');
  return (
    <div className="flex flex-wrap gap-2" role="group">
      {allLabel !== null && <button type="button" className={chip(value === null)} aria-pressed={value === null} onClick={() => onChange(null)}>{allLabel}</button>}
      {options.map((o) => (
        <button key={o.value} type="button" className={chip(value === o.value)} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
          {counts?.[o.value] ? <span className="ml-1.5 tabular-nums opacity-70">{counts[o.value]}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="relative block w-full sm:w-72">
      <span className="sr-only">{placeholder}</span>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-10 w-full rounded-lg border border-line bg-white pr-3 pl-9 text-sm focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none" />
    </label>
  );
}

export function Pager({ page, pageCount, onPage }: { page: number; pageCount: number; onPage: (p: number) => void }) {
  if (pageCount <= 1) return null;
  return (
    <nav className="flex items-center justify-end gap-2 text-sm" aria-label="Pagination">
      <button className="rounded-lg border border-line bg-white p-2 disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="size-4" /></button>
      <span className="tabular-nums text-muted">Page {page} of {pageCount}</span>
      <button className="rounded-lg border border-line bg-white p-2 disabled:opacity-40" disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="size-4" /></button>
    </nav>
  );
}

/** Responsive table wrapper: scrolls horizontally on small screens. */
export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-cream/60 text-xs font-bold tracking-wide text-muted uppercase">
            <tr>{head.map((h, i) => <th key={i} scope="col" className="px-4 py-3 whitespace-nowrap">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">{children}</tbody>
        </table>
      </div>
      {empty}
    </Card>
  );
}

export const shortDate = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
export const dateTime = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const trim = (x: number, digits: number) => String(Number(x.toFixed(digits)));
/** Indian short form for axis ticks: ₹750, ₹1.5k, ₹25k, ₹1.2L, ₹15L. */
export const compactINR = (n: number) => (n >= 100000 ? `₹${trim(n / 100000, n >= 1e6 ? 0 : 1)}L` : n >= 1000 ? `₹${trim(n / 1000, n >= 10000 ? 0 : 1)}k` : `₹${trim(n, 0)}`);

function ChartTip({ active, payload, label, money }: { active?: boolean; payload?: { value: number; payload: Record<string, unknown> }[]; label?: string; money: boolean }) {
  if (!active || !payload?.length) return null;
  const p = payload[0]!;
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2 text-xs shadow-[var(--shadow-card)]">
      <p className="font-semibold text-ink">{label && /^\d{4}-\d{2}-\d{2}$/.test(label) ? new Date(label).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : label}</p>
      <p className="mt-0.5 flex items-center gap-1.5 text-muted"><span className="size-2 rounded-full" style={{ background: SERIES }} />{money ? formatINR(p.value) : p.value.toLocaleString('en-IN')}{typeof p.payload.orders === 'number' && money ? ` · ${p.payload.orders} order${p.payload.orders === 1 ? '' : 's'}` : ''}</p>
    </div>
  );
}

/** One measure over time (single series: the card title names it, so no legend). */
export function TrendChart({ data, dataKey, money = true, height = 240 }: { data: { date: string }[]; dataKey: string; money?: boolean; height?: number }) {
  return (
    <div style={{ height }} role="img" aria-label="Daily trend chart; the table view below lists the same values">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fill: AXIS, fontSize: 12 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={28} />
          <YAxis tickFormatter={money ? compactINR : undefined} tick={{ fill: AXIS, fontSize: 12 }} tickLine={false} axisLine={false} width={52} allowDecimals={false} />
          <Tooltip content={<ChartTip money={money} />} cursor={{ stroke: AXIS, strokeDasharray: '3 3' }} />
          <Line type="monotone" dataKey={dataKey} stroke={SERIES} strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Horizontal bars for a ranked list (e.g. top fabrics by revenue). */
export function RankBars({ data, height }: { data: { name: string; value: number }[]; height?: number }) {
  return (
    <div style={{ height: height ?? Math.max(120, data.length * 44) }} role="img" aria-label="Ranked bar chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }} barCategoryGap={10}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" width={170} tick={{ fill: AXIS, fontSize: 12, width: 400 }} tickLine={false} axisLine={false} tickFormatter={(s: string) => (s.length > 22 ? `${s.slice(0, 21)}…` : s)} />
          <Tooltip content={<ChartTip money />} cursor={{ fill: '#f3ecdf' }} />
          <Bar dataKey="value" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={22} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Collapsible table view of chart data (accessibility + exact numbers). */
export function DataDetails({ rows, columns }: { rows: Record<string, string | number>[]; columns: { key: string; label: string; money?: boolean }[] }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer font-semibold text-neel-800">Show as table</summary>
      <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-line">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-cream text-xs text-muted"><tr>{columns.map((c) => <th key={c.key} className="px-3 py-2">{c.label}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((r, i) => (
              <tr key={i}>{columns.map((c) => <td key={c.key} className="px-3 py-1.5 tabular-nums">{c.money ? formatINR(Number(r[c.key])) : r[c.key]}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** Small reusable "reason" textarea for decisions that need one. */
export function ReasonInput({ value, onChange, label = 'Reason', required }: { value: string; onChange: (v: string) => void; label?: string; required?: boolean }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="font-semibold">{label}{!required && <span className="ml-2 text-xs font-normal text-muted">Optional</span>}</span>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={3} maxLength={500} className="block w-full rounded-lg border border-line px-3 py-2 focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none" />
    </label>
  );
}
