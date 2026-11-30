/**
 * Demand Intelligence (admin). Three kinds of demand are kept apart on purpose:
 *   search demand (what people look for), unmet demand (what they can't find), purchase demand (what they buy).
 * Every number comes from the API already aggregated over at least k distinct people; this page never sees events.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowDownRight, ArrowUpRight, Info, PackageX, RefreshCw, Sparkles, TrendingUp } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  COLOUR_FAMILY_HEX,
  OPPORTUNITY_LABEL,
  type AttributeRow,
  type DemandAttributesResponse,
  type DemandGroupDetail,
  type DemandGroupRow,
  type DemandGroupsResponse,
  type DemandOpportunitiesResponse,
  type DemandOpportunity,
  type DemandOverview,
  type DemandScope,
  type FunnelRates,
  type OpportunityKind,
} from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader, Spinner } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { Chips, DataDetails, PageHeader, SERIES, StatTile, Table, dateTime, shortDate, titleCase } from '../dashboard/kit';

/** Second categorical slot (validated with SERIES: CVD ΔE 23.6, normal ΔE 30.3, both ≥3:1 on white). */
const SERIES_2 = '#d9622b';
const GRID = '#ece6db';
const AXIS = '#6b645b';

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'groups', label: 'Searches & unmet' },
  { value: 'trends', label: 'Trends' },
  { value: 'attributes', label: 'Materials & colours' },
  { value: 'sourcing', label: 'Sourcing suggestions' },
] as const;
type Tab = (typeof TABS)[number]['value'];

const WINDOWS = [
  { value: '4', label: '4 weeks' },
  { value: '8', label: '8 weeks' },
  { value: '12', label: '12 weeks' },
] as const;

const KIND_TONE: Record<OpportunityKind, 'madder' | 'haldi' | 'neel' | 'leaf'> = { SOURCE_NEW: 'madder', RESTOCK: 'haldi', EXPAND_RANGE: 'neel', IMPROVE_LISTINGS: 'leaf' };

function useDemand<T>(path: string, weeks: string, scope: DemandScope, enabled = true) {
  return useQuery({ queryKey: ['admin', 'demand', path, weeks, scope], queryFn: () => api<T>(`/admin/demand/${path}?weeks=${weeks}&scope=${scope}`), enabled });
}

const nf = (n: number) => n.toLocaleString('en-IN');
const label = (s: string) => titleCase(s.replace(/^SAREE_BLOUSE$/, 'Saree blouse'));

export function AdminDemandPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) ?? 'overview';
  const weeks = params.get('weeks') ?? '4';
  const scope: DemandScope = params.get('scope') === 'ALL' ? 'ALL' : 'REAL';
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v === null) next.delete(k);
    else next.set(k, v);
    setParams(next, { replace: true });
  };
  const [openGroup, setOpenGroup] = useState<number | null>(null);

  const overview = useDemand<DemandOverview>('overview', weeks, scope);
  const qc = useQueryClient();
  const recompute = useMutation({
    mutationFn: () => api('/admin/demand/recompute', { method: 'POST' }),
    onSuccess: () => {
      toast.success('Demand groups and suggestions recomputed');
      void qc.invalidateQueries({ queryKey: ['admin', 'demand'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (overview.isPending) return <PageLoader label="Loading demand" />;
  if (overview.error) return <Alert tone="error">{(overview.error as Error).message}</Alert>;
  const o = overview.data;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Admin console"
        title="Demand intelligence"
        actions={
          <Button variant="secondary" icon={<RefreshCw className="size-4" />} loading={recompute.isPending} onClick={() => recompute.mutate()}>
            Recompute now
          </Button>
        }
      >
        What shoppers search for, what they can’t find and what they buy, for complete weeks{' '}
        <span className="font-semibold text-ink">{shortDate(o.window.from)} – {shortDate(o.window.to)}</span> (IST). Groups of fewer than {o.k} people are never shown.
      </PageHeader>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Chips options={WINDOWS} value={weeks as (typeof WINDOWS)[number]['value']} onChange={(v) => set('weeks', v === '4' ? null : v)} allLabel={null} />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-4 accent-neel-800" checked={scope === 'ALL'} onChange={(e) => set('scope', e.target.checked ? 'ALL' : null)} />
          Include simulated demo data
        </label>
        <RunInfo o={o} />
      </div>

      {scope === 'ALL' && o.simulatedPct > 0 && (
        <Alert tone="warning" title="Includes simulated data">
          {o.simulatedPct}% of searches in this view were generated by <code>npm run demand:simulate</code> to demonstrate the dashboard. They are not real shoppers. Untick “Include simulated demo data” to see real activity only.
        </Alert>
      )}

      <Chips options={TABS} value={tab} onChange={(v) => set('tab', v && v !== 'overview' ? v : null)} allLabel={null} />

      {tab === 'overview' && <Overview o={o} weeks={weeks} scope={scope} onGroup={setOpenGroup} onTab={(t) => set('tab', t)} />}
      {tab === 'groups' && <Groups weeks={weeks} scope={scope} onGroup={setOpenGroup} />}
      {tab === 'trends' && <Trends weeks={weeks} scope={scope} onGroup={setOpenGroup} />}
      {tab === 'attributes' && <Attributes weeks={weeks} scope={scope} />}
      {tab === 'sourcing' && <Sourcing weeks={weeks} scope={scope} onGroup={setOpenGroup} />}

      {openGroup !== null && <GroupDialog id={openGroup} weeks={weeks} scope={scope} onClose={() => setOpenGroup(null)} />}
    </div>
  );
}

function RunInfo({ o }: { o: DemandOverview }) {
  const r = o.lastRun;
  if (!r) return <span className="text-sm text-muted">Not computed yet: press “Recompute now”.</span>;
  const grouping = r.method.grouping ?? '';
  const spellingOnly = grouping.endsWith('char-ngram-tfidf');
  return (
    <span className="text-sm text-muted" title={`Grouping: ${grouping}. Summaries: ${r.method.summaries ?? 'template'}.`}>
      <Info className="mr-1.5 inline size-4 align-[-3px]" />
      {r.status === 'FAILED' ? <span className="text-madder-700">Last run failed: {r.error}</span> : <>Groups computed {r.finishedAt ? dateTime(r.finishedAt) : 'now'}</>}
      {spellingOnly && <span> · grouping catches spelling variants, not synonyms (text model not installed)</span>}
    </span>
  );
}

// ------------------------------------------------------------------------------------------ overview
function Delta({ now, before, unit = '', invert = false }: { now: number; before: number | undefined; unit?: string; invert?: boolean }) {
  if (before === undefined) return null;
  const d = Math.round((now - before) * 10) / 10;
  if (d === 0) return <span>no change on the previous period</span>;
  const good = invert ? d < 0 : d > 0;
  const Icon = d > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-semibold', good ? 'text-leaf-700' : 'text-madder-700')}>
      <Icon className="size-3.5" />
      {d > 0 ? '+' : ''}
      {unit === '%' ? `${d} pts` : nf(d)} <span className="font-normal text-muted">vs previous</span>
    </span>
  );
}

function Kpis({ c, p }: { c: FunnelRates; p: FunnelRates | null }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <StatTile label="People searching" value={nf(c.searchers)} sub={<><span className="block">{nf(c.searches)} searches</span><Delta now={c.searchers} before={p?.searchers} /></>} />
      <StatTile label="Unmet searches" value={`${c.unmetPct}%`} sub={<><span className="block">{c.zeroResultPct}% with no results</span><Delta now={c.unmetPct} before={p?.unmetPct} unit="%" invert /></>} />
      <StatTile label="Search → view" value={`${c.clickPct}%`} sub={<Delta now={c.clickPct} before={p?.clickPct} unit="%" />} />
      <StatTile label="Search → add to cart" value={`${c.cartPct}%`} sub={<Delta now={c.cartPct} before={p?.cartPct} unit="%" />} />
      <StatTile label="Search → purchase" value={`${c.purchasePct}%`} sub={<Delta now={c.purchasePct} before={p?.purchasePct} unit="%" />} />
    </div>
  );
}

const TYPE_LABEL = { KEYWORD: 'Text search', ASSISTANT: 'Fabric assistant', IMAGE: 'Photo search' } as const;

function Overview({ o, weeks, scope, onGroup, onTab }: { o: DemandOverview; weeks: string; scope: DemandScope; onGroup: (id: number) => void; onTab: (t: Tab) => void }) {
  const groups = useDemand<DemandGroupsResponse>('groups', weeks, scope);
  const attrs = useDemand<DemandAttributesResponse>('attributes', weeks, scope);
  if (!o.current) {
    return (
      <EmptyState icon={<Info className="size-8" />} title={`Fewer than ${o.k} people searched in this period`}>
        {scope === 'REAL'
          ? 'Real search activity will appear here once enough shoppers have searched in complete weeks. To explore the dashboard now, tick “Include simulated demo data” (after running npm run demand:simulate).'
          : 'Run npm run demand:simulate, then press “Recompute now”.'}
      </EmptyState>
    );
  }
  const g = groups.data?.groups ?? [];
  const searchTop = g.slice(0, 6);
  const unmetTop = unmetList(g).slice(0, 6);
  return (
    <div className="space-y-6">
      <Kpis c={o.current} p={o.previous} />
      <div className="grid gap-4 lg:grid-cols-3">
        <DemandColumn title="Search demand" hint="What people look for (distinct searchers)" onMore={() => onTab('groups')}>
          {groups.isPending ? <Spinner /> : searchTop.map((r) => <GroupLine key={r.id} r={r} value={nf(r.searchers)} onClick={() => onGroup(r.id)} />)}
        </DemandColumn>
        <DemandColumn title="Unmet demand" hint="Searches with no or only partial results, or no matching listing" onMore={() => onTab('groups')}>
          {groups.isPending ? <Spinner /> : unmetTop.length ? unmetTop.map((r) => <GroupLine key={r.id} r={r} value={r.supply?.listings === 0 ? 'no listing' : `${r.unmetPct}%`} onClick={() => onGroup(r.id)} />) : <p className="text-sm text-muted">Nothing significant this period.</p>}
        </DemandColumn>
        <DemandColumn title="Purchase demand" hint="What people buy (distinct buyers, by category)" onMore={() => onTab('attributes')}>
          {attrs.isPending ? <Spinner /> : attrs.data?.categories.length ? attrs.data.categories.slice(0, 6).map((c) => (
            <li key={c.category} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="font-semibold">{c.category}</span>
              <span className="tabular-nums text-muted"><span className="font-semibold text-ink">{nf(c.buyers)}</span> buyers · {c.afterSearchPct}% after a search</span>
            </li>
          )) : <p className="text-sm text-muted">Fewer than {o.k} buyers in every category.</p>}
        </DemandColumn>
      </div>
      <Alert tone="info">A search is not a purchase intention: compare the three columns before acting. Search demand shows interest, unmet demand shows gaps, purchase demand shows what converts.</Alert>
      <section>
        <h2 className="font-sans text-base font-bold">Search to purchase, by search type</h2>
        <div className="mt-3">
          <Table head={['Search type', 'People', 'Searches', 'No results', 'Unmet', '→ View', '→ Cart', '→ Purchase']}>
            {o.byType.map((t) => (
              <tr key={t.type}>
                <td className="px-4 py-2.5 font-semibold">{TYPE_LABEL[t.type]}</td>
                <td className="px-4 py-2.5 tabular-nums">{nf(t.searchers)}</td>
                <td className="px-4 py-2.5 tabular-nums">{nf(t.searches)}</td>
                <td className="px-4 py-2.5 tabular-nums">{t.zeroResultPct}%</td>
                <td className="px-4 py-2.5 tabular-nums">{t.unmetPct}%</td>
                <td className="px-4 py-2.5 tabular-nums">{t.clickPct}%</td>
                <td className="px-4 py-2.5 tabular-nums">{t.cartPct}%</td>
                <td className="px-4 py-2.5 tabular-nums">{t.purchasePct}%</td>
              </tr>
            ))}
          </Table>
        </div>
        <p className="mt-2 text-xs text-muted">Conversions are counted when the product view, cart add or paid order came from that search’s results (same signed-in shopper or same browser). Photo searches never store the photo.</p>
      </section>
    </div>
  );
}

function unmetList(g: DemandGroupRow[]) {
  return g
    .filter((r) => r.supply?.listings === 0 || (r.unmetSearchers !== null && r.unmetPct >= 25))
    .sort((a, b) => Number(b.supply?.listings === 0) - Number(a.supply?.listings === 0) || (b.unmetSearchers ?? 0) - (a.unmetSearchers ?? 0));
}

function DemandColumn({ title, hint, children, onMore }: { title: string; hint: string; children: ReactNode; onMore: () => void }) {
  return (
    <Card className="flex flex-col p-5">
      <h2 className="font-sans text-base font-bold">{title}</h2>
      <p className="text-xs text-muted">{hint}</p>
      <ul className="mt-2 flex-1 divide-y divide-line">{children}</ul>
      <button type="button" onClick={onMore} className="mt-3 self-start text-sm font-semibold text-neel-800 hover:underline">See all →</button>
    </Card>
  );
}

function TrendBadge({ r }: { r: DemandGroupRow }) {
  if (r.trend === 'rising') return <Badge tone="leaf">Rising{r.changePct !== null ? ` +${r.changePct}%` : ''}</Badge>;
  if (r.trend === 'new') return <Badge tone="neel">New</Badge>;
  if (r.trend === 'falling') return <Badge tone="haldi">Falling{r.changePct !== null ? ` ${r.changePct}%` : ''}</Badge>;
  return null;
}

function GroupLine({ r, value, onClick }: { r: DemandGroupRow; value: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:text-neel-800">
        <span className="min-w-0">
          <span className="font-semibold">{r.label}</span> <TrendBadge r={r} />
          {r.topQuery && <span className="block truncate text-xs text-muted">“{r.topQuery}”</span>}
        </span>
        <span className="shrink-0 font-semibold tabular-nums">{value}</span>
      </button>
    </li>
  );
}

// ------------------------------------------------------------------------------------------ groups table
const SORTS = [
  { value: 'searched', label: 'Most searched' },
  { value: 'unmet', label: 'Most unmet' },
  { value: 'rising', label: 'Fastest rising' },
  { value: 'zero', label: 'Zero results' },
] as const;
type Sort = (typeof SORTS)[number]['value'];

function sortGroups(g: DemandGroupRow[], s: Sort) {
  const copy = [...g];
  if (s === 'unmet') return unmetList(copy);
  if (s === 'rising') return copy.filter((r) => r.trend === 'rising' || r.trend === 'new').sort((a, b) => (b.changePct ?? 999) - (a.changePct ?? 999));
  if (s === 'zero') return copy.filter((r) => r.zeroResultPct > 0).sort((a, b) => b.zeroResultPct - a.zeroResultPct);
  return copy;
}

function Spark({ weekly }: { weekly: DemandGroupRow['weekly'] }) {
  const vals = weekly.map((w) => w.searchers);
  const max = Math.max(1, ...vals.map((v) => v ?? 0));
  const pts = vals.map((v, i) => (v === null ? null : `${(i / (vals.length - 1)) * 96 + 2},${30 - (v / max) * 26}`));
  // Withheld weeks (fewer than k people) break the line instead of being drawn as zero.
  const segs: string[][] = [[]];
  pts.forEach((p) => (p ? segs[segs.length - 1]!.push(p) : segs.push([])));
  return (
    <svg viewBox="0 0 100 32" className="h-8 w-24" role="img" aria-label={`Weekly searchers: ${vals.map((v) => v ?? 'withheld').join(', ')}`}>
      {segs.filter((s) => s.length).map((s, i) => (s.length === 1 ? <circle key={i} cx={s[0]!.split(',')[0]} cy={s[0]!.split(',')[1]} r="1.6" fill={SERIES} /> : <polyline key={i} points={s.join(' ')} fill="none" stroke={SERIES} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />))}
    </svg>
  );
}

function Groups({ weeks, scope, onGroup }: { weeks: string; scope: DemandScope; onGroup: (id: number) => void }) {
  const { data, isPending, error } = useDemand<DemandGroupsResponse>('groups', weeks, scope);
  const [sort, setSort] = useState<Sort>('searched');
  if (isPending) return <Spinner />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const rows = sortGroups(data.groups, sort);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={SORTS} value={sort} onChange={(v) => setSort(v ?? 'searched')} allLabel={null} />
        <p className="text-sm text-muted">{data.groups.length} demand groups shown{data.hiddenGroups ? ` · ${data.hiddenGroups} smaller group${data.hiddenGroups === 1 ? '' : 's'} hidden (fewer than ${data.k} people)` : ''}</p>
      </div>
      <Table
        head={['Demand group', 'People', 'Change', 'Unmet', 'No results', '→ View / Cart / Buy', 'Listings', '12 weeks']}
        empty={!rows.length ? <p className="p-6 text-center text-sm text-muted">No groups match this view.</p> : undefined}
      >
        {rows.map((r) => (
          <tr key={r.id} className="hover:bg-cream/50">
            <td className="px-4 py-2.5">
              <button type="button" className="text-left font-semibold hover:text-neel-800" onClick={() => onGroup(r.id)}>{r.label}</button>
              {r.topQuery && <span className="block max-w-56 truncate text-xs text-muted">“{r.topQuery}”</span>}
            </td>
            <td className="px-4 py-2.5 tabular-nums font-semibold">{nf(r.searchers)}</td>
            <td className="px-4 py-2.5 whitespace-nowrap"><TrendBadge r={r} />{r.trend === 'steady' && <span className="text-xs text-muted">{r.changePct === null ? '—' : `${r.changePct > 0 ? '+' : ''}${r.changePct}%`}</span>}</td>
            <td className="px-4 py-2.5 tabular-nums">{r.unmetPct}%</td>
            <td className="px-4 py-2.5 tabular-nums">{r.zeroResultPct}%</td>
            <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-muted">{r.clickPct}% / {r.cartPct}% / {r.purchasePct}%</td>
            <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{r.supply ? (r.supply.listings === 0 ? <Badge tone="madder">None</Badge> : `${r.supply.inStock} of ${r.supply.listings} in stock`) : '—'}</td>
            <td className="px-4 py-1.5"><Spark weekly={r.weekly} /></td>
          </tr>
        ))}
      </Table>
      <p className="text-xs text-muted">
        “Unmet” = no results, results matching only some of the words, or the assistant had to loosen the request. “Change” compares with the previous {weeks} weeks; “Rising” needs a one-sided binomial test p &lt; 0.05 and at least +25%.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ trends
function Trends({ weeks, scope, onGroup }: { weeks: string; scope: DemandScope; onGroup: (id: number) => void }) {
  const { data, isPending, error } = useDemand<DemandGroupsResponse>('groups', weeks, scope);
  if (isPending) return <Spinner />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const rising = data.groups.filter((r) => r.trend === 'rising' || r.trend === 'new');
  const falling = data.groups.filter((r) => r.trend === 'falling');
  const top = data.groups.slice(0, 12);
  const months = top[0]?.monthly.map((m) => m.month) ?? [];
  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="flex items-center gap-2 font-sans text-base font-bold"><TrendingUp className="size-4 text-leaf-700" /> Increasing demand</h2>
          <p className="text-xs text-muted">Significantly more people than in the previous {weeks} weeks</p>
          <ul className="mt-2 divide-y divide-line">
            {rising.length ? rising.map((r) => <GroupLine key={r.id} r={r} value={`${nf(r.previousSearchers ?? 0)} → ${nf(r.searchers)}`} onClick={() => onGroup(r.id)} />) : <li className="py-2 text-sm text-muted">No significant increases.</li>}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="flex items-center gap-2 font-sans text-base font-bold"><ArrowDownRight className="size-4 text-haldi-700" /> Decreasing demand</h2>
          <p className="text-xs text-muted">Significantly fewer people than in the previous {weeks} weeks</p>
          <ul className="mt-2 divide-y divide-line">
            {falling.length ? falling.map((r) => <GroupLine key={r.id} r={r} value={`${nf(r.previousSearchers ?? 0)} → ${nf(r.searchers)}`} onClick={() => onGroup(r.id)} />) : <li className="py-2 text-sm text-muted">No significant decreases.</li>}
          </ul>
        </Card>
      </div>
      <section>
        <h2 className="font-sans text-base font-bold">People searching per week · top groups</h2>
        <p className="text-xs text-muted">Complete weeks (Mon–Sun). Gaps are weeks with fewer than {data.k} people, which are withheld.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {top.map((r) => (
            <button key={r.id} type="button" onClick={() => onGroup(r.id)} className="rounded-[var(--radius-card)] border border-line bg-white p-4 text-left shadow-[var(--shadow-card)] hover:border-neel-200">
              <div className="flex items-start justify-between gap-2">
                <span className="font-semibold">{r.label}</span>
                <TrendBadge r={r} />
              </div>
              <WeeklyChart data={r.weekly} height={90} compact />
            </button>
          ))}
        </div>
      </section>
      {months.length === 2 && (
        <section>
          <h2 className="font-sans text-base font-bold">Month on month</h2>
          <div className="mt-3">
            <Table head={['Demand group', monthName(months[0]!), monthName(months[1]!), 'Change']}>
              {top.map((r) => {
                const [a, b] = r.monthly.map((m) => m.searchers);
                const ch = a && b !== null && b !== undefined ? Math.round(((b - a) / a) * 100) : null;
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 font-semibold">{r.label}</td>
                    <td className="px-4 py-2.5 tabular-nums">{a === null ? <Withheld k={data.k} /> : nf(a ?? 0)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{b === null ? <Withheld k={data.k} /> : nf(b ?? 0)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{ch === null ? '—' : `${ch > 0 ? '+' : ''}${ch}%`}</td>
                  </tr>
                );
              })}
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}

const monthName = (d: string) => new Date(d).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const Withheld = ({ k }: { k: number }) => <span className="text-muted" title={`Fewer than ${k} people`}>&lt; {k}</span>;

function WeeklyChart({ data, height = 200, compact = false }: { data: DemandGroupRow['weekly']; height?: number; compact?: boolean }) {
  return (
    <div style={{ height }} role="img" aria-label={`People searching per week: ${data.map((d) => `${shortDate(d.week)} ${d.searchers ?? 'withheld'}`).join(', ')}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: compact ? -28 : 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="week" tickFormatter={shortDate} tick={{ fill: AXIS, fontSize: compact ? 10 : 12 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={compact ? 40 : 24} />
          <YAxis tick={{ fill: AXIS, fontSize: compact ? 10 : 12 }} tickLine={false} axisLine={false} width={compact ? 52 : 40} allowDecimals={false} />
          <Tooltip
            cursor={{ stroke: AXIS, strokeDasharray: '3 3' }}
            content={({ active, payload, label: l }) =>
              active && payload?.length ? (
                <div className="rounded-lg border border-line bg-white px-3 py-2 text-xs shadow-[var(--shadow-card)]">
                  <p className="font-semibold text-ink">Week of {shortDate(String(l))}</p>
                  <p className="mt-0.5 text-muted">{payload[0]!.value === null || payload[0]!.value === undefined ? 'Withheld (too few people)' : `${nf(Number(payload[0]!.value))} people`}</p>
                </div>
              ) : null
            }
          />
          <Line type="monotone" dataKey="searchers" stroke={SERIES} strokeWidth={2} dot={{ r: compact ? 0 : 3, fill: SERIES, strokeWidth: 0 }} activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }} connectNulls={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ attributes
function Attributes({ weeks, scope }: { weeks: string; scope: DemandScope }) {
  const { data, isPending, error } = useDemand<DemandAttributesResponse>('attributes', weeks, scope);
  if (isPending) return <Spinner />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">Share of people who searched for each value, next to the share of buyers who bought it. A big gap means interest that isn’t converting, or sales that search doesn’t explain. Values with fewer than {data.k} people are left out.</p>
      <AttrSection title="Most searched materials" rows={data.materials} />
      <AttrSection title="Most searched designs" rows={data.patterns} />
      <AttrSection title="Most searched colours" rows={data.colours} colours />
      <section>
        <h2 className="font-sans text-base font-bold">Purchase demand by category</h2>
        <div className="mt-3">
          <Table head={['Category', 'Buyers', 'Purchases', 'After a search']} empty={!data.categories.length ? <p className="p-6 text-center text-sm text-muted">Fewer than {data.k} buyers in every category.</p> : undefined}>
            {data.categories.map((c) => (
              <tr key={c.category}>
                <td className="px-4 py-2.5 font-semibold">{c.category}</td>
                <td className="px-4 py-2.5 tabular-nums">{nf(c.buyers)}</td>
                <td className="px-4 py-2.5 tabular-nums">{nf(c.purchases)}</td>
                <td className="px-4 py-2.5 tabular-nums">{c.afterSearchPct}%</td>
              </tr>
            ))}
          </Table>
        </div>
      </section>
    </div>
  );
}

function AttrSection({ title, rows, colours = false }: { title: string; rows: AttributeRow[]; colours?: boolean }) {
  const data = rows.slice(0, 10).map((r) => ({ name: label(r.value), Searched: r.searchSharePct ?? 0, Bought: r.purchaseSharePct ?? 0, raw: r }));
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-sans text-base font-bold">{title}</h2>
        <ul className="flex gap-4 text-xs text-ink" aria-label="Legend">
          <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: SERIES }} />Share of searchers</li>
          <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: SERIES_2 }} />Share of buyers</li>
        </ul>
      </div>
      {!data.length ? (
        <p className="mt-2 text-sm text-muted">Not enough people this period.</p>
      ) : (
        <>
          <div style={{ height: Math.max(140, data.length * 46 + 40) }} role="img" aria-label={`${title}: share of searchers and of buyers. The table view below lists the values.`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }} barCategoryGap={8} barGap={2}>
                <CartesianGrid stroke={GRID} horizontal={false} />
                <XAxis type="number" unit="%" tick={{ fill: AXIS, fontSize: 12 }} tickLine={false} axisLine={false} />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={130}
                  tickLine={false}
                  axisLine={false}
                  tick={colours ? <ColourTick /> : { fill: AXIS, fontSize: 12 }}
                />
                <Tooltip
                  cursor={{ fill: '#f3ecdf' }}
                  content={({ active, payload, label: l }) => {
                    if (!active || !payload?.length) return null;
                    const r = (payload[0]!.payload as { raw: AttributeRow }).raw;
                    return (
                      <div className="rounded-lg border border-line bg-white px-3 py-2 text-xs shadow-[var(--shadow-card)]">
                        <p className="font-semibold text-ink">{String(l)}</p>
                        <p className="mt-0.5 flex items-center gap-1.5 text-muted"><span className="size-2 rounded-full" style={{ background: SERIES }} />Searched: {r.searchers === null ? 'fewer than k people' : `${nf(r.searchers)} people (${r.searchSharePct}%), ${r.unmetPct}% unmet`}</p>
                        <p className="mt-0.5 flex items-center gap-1.5 text-muted"><span className="size-2 rounded-full" style={{ background: SERIES_2 }} />Bought: {r.buyers === null ? 'fewer than k buyers' : `${nf(r.buyers)} buyers (${r.purchaseSharePct}%)`}</p>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="Searched" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={14} stroke="#fff" strokeWidth={1} />
                <Bar dataKey="Bought" fill={SERIES_2} radius={[0, 4, 4, 0]} maxBarSize={14} stroke="#fff" strokeWidth={1} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <DataDetails
            rows={rows.map((r) => ({ value: label(r.value), searchers: r.searchers ?? `< k`, share: r.searchSharePct === null ? '—' : `${r.searchSharePct}%`, unmet: r.unmetPct === null ? '—' : `${r.unmetPct}%`, buyers: r.buyers ?? '< k', bshare: r.purchaseSharePct === null ? '—' : `${r.purchaseSharePct}%` }))}
            columns={[{ key: 'value', label: 'Value' }, { key: 'searchers', label: 'People searching' }, { key: 'share', label: 'Share' }, { key: 'unmet', label: 'Unmet' }, { key: 'buyers', label: 'Buyers' }, { key: 'bshare', label: 'Share of buyers' }]}
          />
        </>
      )}
    </Card>
  );
}

function ColourTick(props: { x?: number; y?: number; payload?: { value: string } }) {
  const { x = 0, y = 0, payload } = props;
  const fam = (payload?.value ?? '').toUpperCase() as keyof typeof COLOUR_FAMILY_HEX;
  return (
    <g transform={`translate(${x},${y})`}>
      <circle cx={-112} cy={0} r={6} fill={COLOUR_FAMILY_HEX[fam] ?? '#ccc'} stroke="#d6cfc3" />
      <text x={-100} y={4} fill={AXIS} fontSize={12} textAnchor="start">{payload?.value}</text>
    </g>
  );
}

// ------------------------------------------------------------------------------------------ sourcing
function Sourcing({ weeks, scope, onGroup }: { weeks: string; scope: DemandScope; onGroup: (id: number) => void }) {
  const { data, isPending, error } = useDemand<DemandOpportunitiesResponse>('opportunities', weeks, scope);
  const [kind, setKind] = useState<OpportunityKind | null>(null);
  if (isPending) return <Spinner />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const list = data.opportunities.filter((o) => !kind || o.kind === kind);
  const counts = data.opportunities.reduce<Partial<Record<OpportunityKind, number>>>((m, o) => ({ ...m, [o.kind]: (m[o.kind] ?? 0) + 1 }), {});
  const opts = (Object.keys(OPPORTUNITY_LABEL) as OpportunityKind[]).map((k) => ({ value: k, label: OPPORTUNITY_LABEL[k] }));
  const winWeeks = data.opportunities[0]?.evidence.weeks;
  return (
    <div className="space-y-4">
      <Alert tone="info">
        Ranked by an opportunity score: 35% how many people searched, 30% how many didn’t find a good match, 20% growth, 15% supply gap. Every suggestion shows the numbers behind it.
        {winWeeks && String(winWeeks) !== weeks ? ` Suggestions always cover the last ${winWeeks} complete weeks.` : ''}
      </Alert>
      <Chips options={opts} value={kind} onChange={setKind} counts={counts} />
      {!list.length ? (
        <EmptyState icon={<Sparkles className="size-8" />} title="No suggestions">{data.run ? 'Nothing passes the thresholds in this view.' : 'Press “Recompute now” to generate suggestions.'}</EmptyState>
      ) : (
        <ol className="grid gap-4 lg:grid-cols-2">
          {list.map((o, i) => <OpportunityCard key={o.id} o={o} rank={i + 1} onGroup={onGroup} />)}
        </ol>
      )}
    </div>
  );
}

function Evidence({ label: l, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-lg bg-cream/70 px-3 py-2">
      <dt className="text-xs text-muted">{l}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function OpportunityCard({ o, rank, onGroup }: { o: DemandOpportunity; rank: number; onGroup: (id: number) => void }) {
  const e = o.evidence;
  return (
    <li>
      <Card className="flex h-full flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-muted">#{rank} · score {o.score.toFixed(2)}</p>
            <h3 className="mt-0.5 font-sans text-lg font-bold">{o.label}</h3>
          </div>
          <Badge tone={KIND_TONE[o.kind]}>{o.kind === 'SOURCE_NEW' && <PackageX className="mr-1 size-3.5" />}{OPPORTUNITY_LABEL[o.kind]}</Badge>
        </div>
        <p className="mt-2 text-sm">{o.summary}</p>
        <p className="mt-1 text-xs text-muted">{o.summarySource === 'LLM' ? 'Worded by Gemini from the numbers below (checked: no other numbers allowed).' : 'Written from a template using the numbers below.'}</p>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Evidence label="People searching" value={nf(e.searchers)} />
          <Evidence label="Unmet" value={`${e.unmetSharePct}%`} />
          <Evidence label="vs previous" value={e.changePct === null ? (e.trend === 'new' ? 'new' : '—') : `${e.changePct > 0 ? '+' : ''}${e.changePct}%`} />
          <Evidence label="Listings in stock" value={`${e.inStock} / ${e.listings}`} />
        </dl>
        {o.kind === 'IMPROVE_LISTINGS' && <p className="mt-2 text-xs text-muted">Click → cart: {e.cartPerClickPct}% here vs {e.marketCartPerClickPct}% across the marketplace.</p>}
        <div className="mt-auto pt-3">
          <button type="button" className="text-sm font-semibold text-neel-800 hover:underline" onClick={() => onGroup(o.groupId)}>View demand group →</button>
        </div>
      </Card>
    </li>
  );
}

// ------------------------------------------------------------------------------------------ group detail
function GroupDialog({ id, weeks, scope, onClose }: { id: number; weeks: string; scope: DemandScope; onClose: () => void }) {
  const { data, isPending, error } = useQuery({ queryKey: ['admin', 'demand', 'group', id, weeks, scope], queryFn: () => api<DemandGroupDetail>(`/admin/demand/groups/${id}?weeks=${weeks}&scope=${scope}`) });
  const g = data?.group;
  return (
    <Dialog open onClose={onClose} title={g?.label ?? 'Demand group'} wide>
      {isPending ? <Spinner /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1 text-sm">
          <div className="flex flex-wrap gap-2"><TrendBadge r={g!} />{g!.supply?.listings === 0 && <Badge tone="madder">No matching listing</Badge>}</div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Evidence label="People searching" value={nf(g!.searchers)} />
            <Evidence label="Previous period" value={g!.previousSearchers === null ? `< ${data.k}` : nf(g!.previousSearchers)} />
            <Evidence label="Unmet searches" value={`${g!.unmetPct}%`} />
            <Evidence label="Listings in stock" value={g!.supply ? `${g!.supply.inStock} / ${g!.supply.listings}` : '—'} />
            <Evidence label="→ View" value={`${g!.clickPct}%`} />
            <Evidence label="→ Cart" value={`${g!.cartPct}%`} />
            <Evidence label="→ Purchase" value={`${g!.purchasePct}%`} />
            <Evidence label="Sellers" value={g!.supply ? nf(g!.supply.sellers) : '—'} />
          </dl>
          <section>
            <h3 className="font-sans font-bold">People searching per week</h3>
            <WeeklyChart data={g!.weekly} height={180} />
            <DataDetails rows={g!.weekly.map((w) => ({ week: shortDate(w.week), searchers: w.searchers ?? `< ${data.k}` }))} columns={[{ key: 'week', label: 'Week of' }, { key: 'searchers', label: 'People' }]} />
          </section>
          <section className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="font-sans font-bold">How people phrase it</h3>
              {data.phrasings.length ? (
                <ul className="mt-1 space-y-1">{data.phrasings.map((p) => <li key={p.query} className="flex justify-between gap-3"><span>“{p.query}”</span><span className="tabular-nums text-muted">{nf(p.searchers)}</span></li>)}</ul>
              ) : <p className="mt-1 text-muted">No single wording was used by {data.k}+ people.</p>}
            </div>
            <div>
              <h3 className="font-sans font-bold">Mentioned with it</h3>
              {data.facets.colours.length + data.facets.usage.length ? (
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {data.facets.colours.map((c) => (
                    <li key={c.value} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1">
                      <span className="size-2.5 rounded-full border border-line" style={{ background: COLOUR_FAMILY_HEX[c.value as keyof typeof COLOUR_FAMILY_HEX] ?? '#ccc' }} />{label(c.value)} <span className="tabular-nums text-muted">{c.searchers}</span>
                    </li>
                  ))}
                  {data.facets.usage.map((u) => <li key={u.value} className="rounded-full border border-line px-2.5 py-1">{label(u.value)} <span className="tabular-nums text-muted">{u.searchers}</span></li>)}
                </ul>
              ) : <p className="mt-1 text-muted">No colour or garment mentioned by {data.k}+ people.</p>}
            </div>
          </section>
          <p className="text-xs text-muted">
            Grouped by: {[...data.attributes.names, ...data.attributes.materials.map(label), ...data.attributes.patterns.map(label), ...data.attributes.properties, ...data.attributes.residual.map((r) => `“${r}”`)].join(' · ') || 'garment or colour only'}.
            Only wordings, colours and garments used by at least {data.k} different people are listed.
          </p>
        </div>
      )}
    </Dialog>
  );
}
