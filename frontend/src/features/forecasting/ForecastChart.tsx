/**
 * History + forecast with its 10th-90th percentile range. Two identities (sold / forecast) use the two
 * validated categorical slots and differ in line style too (solid vs dashed), so colour is never the only cue.
 */
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DataDetails, SERIES, shortDate } from '../dashboard/kit';

export const FORECAST = '#d9622b';
const GRID = '#ece6db';
const AXIS = '#6b645b';

export interface ChartPoint {
  week: string;
  actual?: number | null;
  median?: number | null;
  range?: [number, number] | null;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');

export function Legend({ actualLabel = 'Sold', forecastLabel = 'Forecast (median)', rangeLabel = 'Likely range (80%)' }: { actualLabel?: string; forecastLabel?: string; rangeLabel?: string }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink" aria-label="Legend">
      <li className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: SERIES }} />{actualLabel}</li>
      <li className="inline-flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed" style={{ borderColor: FORECAST }} />{forecastLabel}</li>
      <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm" style={{ background: FORECAST, opacity: 0.18 }} />{rangeLabel}</li>
    </ul>
  );
}

export function ForecastChart({ data, unit, height = 280, label, money = false }: { data: ChartPoint[]; unit: string; height?: number; label: string; money?: boolean }) {
  const v = (n: number) => (money ? `₹${fmt(n)}` : `${fmt(n)} ${unit}`);
  const describe = data
    .map((d) => `${shortDate(d.week)}: ${d.actual != null ? `actual ${v(d.actual)}` : ''}${d.median != null ? ` forecast ${v(d.median)} (${v(d.range?.[0] ?? 0)}–${v(d.range?.[1] ?? 0)})` : ''}`)
    .join('; ');
  return (
    <div>
      <div style={{ height }} role="img" aria-label={`${label}. ${describe}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="week" tickFormatter={shortDate} tick={{ fill: AXIS, fontSize: 12 }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={28} />
            <YAxis tick={{ fill: AXIS, fontSize: 12 }} tickLine={false} axisLine={false} width={56} tickFormatter={(n) => (money ? `₹${fmt(n)}` : fmt(n))} domain={money ? ['auto', 'auto'] : [0, 'auto']} />
            <Tooltip
              cursor={{ stroke: AXIS, strokeDasharray: '3 3' }}
              content={({ active, payload, label: l }) => {
                if (!active || !payload?.length) return null;
                const d = payload[0]!.payload as ChartPoint;
                return (
                  <div className="rounded-lg border border-line bg-white px-3 py-2 text-xs shadow-[var(--shadow-card)]">
                    <p className="font-semibold text-ink">Week of {shortDate(String(l))}</p>
                    {d.actual != null && <p className="mt-0.5 flex items-center gap-1.5 text-muted"><span className="size-2 rounded-full" style={{ background: SERIES }} />Actual: {v(d.actual)}</p>}
                    {d.median != null && <p className="mt-0.5 flex items-center gap-1.5 text-muted"><span className="size-2 rounded-full" style={{ background: FORECAST }} />Forecast: {v(d.median)}</p>}
                    {d.range && <p className="mt-0.5 pl-3.5 text-muted">Likely {v(d.range[0])} – {v(d.range[1])}</p>}
                  </div>
                );
              }}
            />
            <Area dataKey="range" stroke="none" fill={FORECAST} fillOpacity={0.18} isAnimationActive={false} connectNulls={false} />
            <Line dataKey="actual" stroke={SERIES} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} connectNulls={false} />
            <Line dataKey="median" stroke={FORECAST} strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3, fill: FORECAST, strokeWidth: 0 }} activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} connectNulls={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <DataDetails
        rows={data.map((d) => ({ week: shortDate(d.week), actual: d.actual != null ? v(d.actual) : '—', median: d.median != null ? v(d.median) : '—', range: d.range ? `${v(d.range[0])} – ${v(d.range[1])}` : '—' }))}
        columns={[{ key: 'week', label: 'Week of' }, { key: 'actual', label: 'Actual' }, { key: 'median', label: 'Forecast' }, { key: 'range', label: 'Likely range (80%)' }]}
      />
    </div>
  );
}
