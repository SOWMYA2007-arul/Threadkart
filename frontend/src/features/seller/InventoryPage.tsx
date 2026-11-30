import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Boxes, History } from 'lucide-react';
import { stockAdjustSchema, UNIT_LABEL } from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, EmptyState } from '../../components/ui/Feedback';
import { SelectField, TextField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api } from '../../lib/api';
import { Chips, dateTime, PageHeader, SearchBox, Table, titleCase, useDebounced } from '../dashboard/kit';
import { PRODUCT_STATUS_UI, useInventory, type InventoryRow } from './api';

export function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const low = params.get('low') === 'true';
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, isPending, error } = useInventory(low, dq);
  const [adjusting, setAdjusting] = useState<InventoryRow | null>(null);
  const [history, setHistory] = useState<InventoryRow | null>(null);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Seller dashboard" title="Inventory">Every change is recorded in a stock ledger. Reserved stock is held for orders awaiting payment (up to 15 minutes).</PageHeader>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={[{ value: 'low', label: 'Low stock only' }]} value={low ? 'low' : null} onChange={(v) => setParams(v ? { low: 'true' } : {})} />
        <SearchBox value={q} onChange={setQ} placeholder="Search name or SKU" />
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <Table head={['Fabric / colour', 'SKU', 'On hand', 'Reserved', 'Available', '']} empty={data.length === 0 && <EmptyState icon={<Boxes className="size-6" />} title={low ? 'Nothing is running low' : 'No stock yet'} />}>
          {data.map((r) => {
            const u = UNIT_LABEL[r.priceUnit];
            return (
              <tr key={r.variantId} className={r.isActive ? '' : 'opacity-60'}>
                <td className="px-4 py-3">
                  <Link to={`/seller/products/${r.productId}`} className="flex items-center gap-2.5 font-semibold hover:text-neel-800">
                    <span className="size-4 shrink-0 rounded-full border border-line" style={{ background: r.colourHex ?? '#ccc' }} />
                    <span className="min-w-0"><span className="line-clamp-1">{r.productName}</span><span className="block text-xs font-normal text-muted">{r.colourName}{r.sizeLabel && ` · Size ${r.sizeLabel}`}{!r.isActive && ' · inactive'} · {PRODUCT_STATUS_UI[r.productStatus].label}</span></span>
                  </Link>
                </td>
                <td className="px-4 py-3 font-mono text-xs">{r.sku}</td>
                <td className="px-4 py-3 tabular-nums">{r.onHand} {u}</td>
                <td className="px-4 py-3 tabular-nums text-muted">{r.reserved} {u}</td>
                <td className="px-4 py-3 tabular-nums">
                  <span className="font-semibold">{r.available} {u}</span> {r.isLow && <Badge tone="haldi">Low</Badge>}
                  <span className="block text-xs text-muted">alert at {r.threshold}</span>
                </td>
                <td className="px-4 py-3 text-right whitespace-nowrap">
                  <Button size="sm" variant="secondary" onClick={() => setAdjusting(r)}>Adjust</Button>
                  <button className="ml-1 rounded p-2 text-muted hover:text-neel-800" onClick={() => setHistory(r)} aria-label={`Stock history for ${r.sku}`} title="History"><History className="size-4" /></button>
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {adjusting && <AdjustDialog row={adjusting} onClose={() => setAdjusting(null)} />}
      {history && <HistoryDialog row={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function AdjustDialog({ row, onClose }: { row: InventoryRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ reason: 'RESTOCK' as 'RESTOCK' | 'ADJUSTMENT', change: '', note: '', lowStockThreshold: String(row.threshold) });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const u = UNIT_LABEL[row.priceUnit];
  const change = Number(form.change) || 0;
  const signed = form.reason === 'RESTOCK' ? Math.abs(change) : change;
  const submit = async () => {
    const parsed = stockAdjustSchema.safeParse({ ...form, change: signed });
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setBusy(true);
    try {
      await api(`/seller/inventory/${row.variantId}/adjust`, { method: 'POST', body: parsed.data });
      await qc.invalidateQueries({ queryKey: ['seller'] });
      toast.success('Stock updated');
      onClose();
    } catch (err) {
      setErrors({ change: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Adjust ${row.colourName ?? row.sku}`}>
      <div className="space-y-4">
        <p className="text-sm text-muted">{row.productName} · {row.onHand} {u} on hand, {row.reserved} reserved</p>
        <SelectField label="Type" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value as typeof form.reason })}>
          <option value="RESTOCK">Restock (add new stock)</option>
          <option value="ADJUSTMENT">Correction (count, damage, loss)</option>
        </SelectField>
        <TextField label={form.reason === 'RESTOCK' ? `Quantity to add (${u})` : `Change (${u}, use − to reduce)`} type="number" step="0.5" value={form.change} onChange={(e) => setForm({ ...form, change: e.target.value })} error={errors.change} autoFocus />
        <TextField label="Note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} error={errors.note} placeholder={form.reason === 'RESTOCK' ? 'e.g. New bolt from mill' : 'e.g. 2 m water-damaged'} maxLength={200} />
        <TextField label="Low-stock alert at" type="number" value={form.lowStockThreshold} onChange={(e) => setForm({ ...form, lowStockThreshold: e.target.value })} />
        {change !== 0 && <p className="text-sm">New on-hand: <strong className="tabular-nums">{Math.round((row.onHand + signed) * 100) / 100} {u}</strong></p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy}>Save</Button>
        </div>
      </div>
    </Dialog>
  );
}

function HistoryDialog({ row, onClose }: { row: InventoryRow; onClose: () => void }) {
  const { data, isPending } = useQuery({
    queryKey: ['seller', 'movements', row.variantId],
    queryFn: () => api<{ items: { id: string; type: string; quantity: number; referenceType: string | null; note: string | null; createdAt: string }[] }>(`/seller/inventory/${row.variantId}/movements`).then((r) => r.items),
  });
  return (
    <Dialog open onClose={onClose} title={`History · ${row.sku}`}>
      {isPending ? <PageLoader /> : data?.length ? (
        <ul className="max-h-96 divide-y divide-line overflow-auto text-sm">
          {data.map((m) => (
            <li key={m.id} className="flex items-start justify-between gap-3 py-2">
              <div><p className="font-semibold">{titleCase(m.type)}</p><p className="text-xs text-muted">{m.note ?? m.referenceType ?? ''} · {dateTime(m.createdAt)}</p></div>
              <span className={`font-semibold tabular-nums ${m.quantity < 0 ? 'text-madder-700' : 'text-leaf-700'}`}>{m.quantity > 0 ? '+' : ''}{m.quantity}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">No movements yet.</p>}
    </Dialog>
  );
}
