import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { AlertTriangle, CheckCircle2, Circle, FileText, PackageCheck, RotateCcw, Trash2, Truck, Upload, XCircle } from 'lucide-react';
import { DOCUMENT_TYPES, sellerProfileSchema, type SellerStatus } from '@threadkart/shared';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Alert, Badge, Card } from '../../components/ui/Feedback';
import { TextField, SelectField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, apiUpload, ApiError } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { useAuth } from '../auth/AuthProvider';
import { DataDetails, PageHeader, StatTile, titleCase, TrendChart } from '../dashboard/kit';
import { useSellerAnalytics, useSellerMe, type SellerMe } from './api';

const statusUi: Record<SellerStatus, { tone: 'haldi' | 'leaf' | 'madder' | 'neutral'; label: string }> = {
  PENDING: { tone: 'haldi', label: 'Awaiting approval' },
  APPROVED: { tone: 'leaf', label: 'Approved' },
  REJECTED: { tone: 'madder', label: 'Not approved' },
  SUSPENDED: { tone: 'madder', label: 'Suspended' },
};

const DOC_LABEL: Record<(typeof DOCUMENT_TYPES)[number], string> = {
  GST_CERTIFICATE: 'GST registration certificate', UDYAM: 'Udyam (MSME) certificate', PAN: 'Business PAN', BANK_PROOF: 'Cancelled cheque / bank letter', TRADE_LICENCE: 'Trade licence', OTHER: 'Other',
};

export function SellerHomePage() {
  const { data: s, isPending, error } = useSellerMe();
  if (isPending) return <PageLoader />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const ui = statusUi[s.status];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Seller dashboard" title={s.businessName} actions={<Badge tone={ui.tone}>{ui.label}</Badge>}>
        {titleCase(s.sellerType)}{s.displayLocation ? ` · ${s.displayLocation}` : ''} · joined {new Date(s.createdAt).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
      </PageHeader>

      {s.status === 'PENDING' && <Alert tone="info" title="Your business is under review">You can prepare listings now. They go live after we approve your business and review each listing.</Alert>}
      {s.status === 'REJECTED' && <Alert tone="error" title="Application not approved">{s.rejectionReason ?? 'Contact support for details.'}</Alert>}
      {s.status === 'SUSPENDED' && <Alert tone="error" title="Your shop is suspended">{s.rejectionReason ?? 'Your listings are hidden.'} You can still view orders and data, but can’t make changes.</Alert>}

      {s.status === 'APPROVED' ? <Performance /> : <GettingStarted s={s} />}
      <div className="grid gap-6 xl:grid-cols-2">
        <ProfileCard s={s} />
        <DocumentsCard s={s} />
      </div>
    </div>
  );
}

function Performance() {
  const { data: a } = useSellerAnalytics(30);
  if (!a) return <Card className="h-80 animate-pulse bg-cream-200/50"><span className="sr-only">Loading</span></Card>;
  const actions = [
    { n: a.pendingActions.toPrepare, label: 'to prepare', to: '/seller/orders?status=CONFIRMED', Icon: PackageCheck },
    { n: a.pendingActions.toShip, label: 'to ship', to: '/seller/orders?status=PROCESSING', Icon: Truck },
    { n: a.pendingActions.returns, label: 'open returns', to: '/seller/orders?status=RETURN_REQUESTED', Icon: RotateCcw },
    { n: a.lowStock, label: 'low-stock colours', to: '/seller/inventory?low=true', Icon: AlertTriangle },
  ];
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {actions.map(({ n, label, to, Icon }) => (
          <Link key={label} to={to} className={`flex items-center gap-3 rounded-xl border p-4 text-sm font-semibold transition-colors ${n ? 'border-haldi-100 bg-haldi-50 text-haldi-700 hover:border-haldi-400' : 'border-line bg-white text-muted hover:border-neel-200'}`}>
            <Icon className="size-5" /> <span className="font-display text-2xl tabular-nums">{n}</span> {label}
          </Link>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Revenue · 30 days" value={formatINR(a.totals.revenue)} sub="Goods value incl. GST, paid orders" />
        <StatTile label="Orders" value={a.totals.orders} sub={a.totals.cancelled ? `${a.totals.cancelled} cancelled` : undefined} />
        <StatTile label="Average order" value={formatINR(a.totals.averageOrderValue)} />
        <StatTile label="Refunded" value={formatINR(a.totals.refunds)} />
      </div>
      <Card className="p-5 sm:p-6">
        <div className="flex items-baseline justify-between">
          <h2 className="font-sans text-base font-bold">Daily revenue · last 30 days</h2>
          <Link to="/seller/analytics" className="text-sm font-semibold text-neel-800 hover:underline">Full analytics</Link>
        </div>
        <div className="mt-4"><TrendChart data={a.daily} dataKey="revenue" /></div>
        <DataDetails rows={a.daily} columns={[{ key: 'date', label: 'Date' }, { key: 'revenue', label: 'Revenue', money: true }, { key: 'orders', label: 'Orders' }]} />
      </Card>
    </>
  );
}

function GettingStarted({ s }: { s: SellerMe }) {
  const { user } = useAuth();
  const steps = [
    { done: true, label: 'Create seller account' },
    { done: Boolean(user?.emailVerified), label: 'Verify your email' },
    { done: Boolean(s.gstin), label: 'Add GSTIN (below)' },
    { done: s.documents.length > 0, label: 'Upload verification documents (below)' },
    { done: s.status === 'APPROVED', failed: s.status === 'REJECTED', label: 'Admin approval' },
    { done: s.productCount > 0, label: 'Prepare your first listing', to: '/seller/products/new' },
  ];
  return (
    <Card className="p-6 sm:p-8">
      <h2 className="text-xl font-semibold">Getting started</h2>
      <ol className="mt-5 divide-y divide-line">
        {steps.map((st) => (
          <li key={st.label} className="flex items-center gap-3 py-3.5">
            {st.done ? <CheckCircle2 className="size-5 text-leaf-600" /> : st.failed ? <XCircle className="size-5 text-madder-600" /> : <Circle className="size-5 text-line" />}
            <span className={st.done ? 'text-muted line-through' : 'font-medium'}>{st.label}</span>
            {st.to && !st.done && <ButtonLink to={st.to} size="sm" variant="secondary" className="ml-auto">Start</ButtonLink>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function ProfileCard({ s }: { s: SellerMe }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ gstin: s.gstin ?? '', displayLocation: s.displayLocation ?? '', description: s.description ?? '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const readOnly = s.status === 'SUSPENDED';
  const save = async () => {
    const parsed = sellerProfileSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await api('/seller/me', { method: 'PATCH', body: parsed.data });
      await qc.invalidateQueries({ queryKey: ['seller', 'me'] });
      toast.success('Shop profile saved');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'GSTIN_TAKEN') setErrors({ gstin: err.message });
      else toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card className="space-y-4 p-6">
      <h2 className="font-sans text-base font-bold">Shop profile</h2>
      <TextField label="GSTIN" value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} error={errors.gstin} maxLength={15} disabled={readOnly || (Boolean(s.gstin) && s.status === 'APPROVED')} hint={s.gstin && s.status === 'APPROVED' ? 'Contact support to change a verified GSTIN.' : 'Shown on invoices.'} />
      <TextField label="Location shown to buyers" value={form.displayLocation} onChange={(e) => setForm({ ...form, displayLocation: e.target.value })} placeholder="e.g. Surat, Gujarat" optional disabled={readOnly} />
      <label className="block space-y-1.5 text-sm">
        <span className="font-semibold">About your business</span>
        <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={4} maxLength={1000} disabled={readOnly} className="block w-full rounded-lg border border-line px-3.5 py-2.5 text-[15px] focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none" />
      </label>
      {!readOnly && <Button onClick={save} loading={saving}>Save profile</Button>}
    </Card>
  );
}

function DocumentsCard({ s }: { s: SellerMe }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [type, setType] = useState<(typeof DOCUMENT_TYPES)[number]>('GST_CERTIFICATE');
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['seller', 'me'] });
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast.error('Files must be 5 MB or smaller.');
    const fd = new FormData();
    fd.append('documentType', type);
    fd.append('file', file);
    setBusy(true);
    try {
      await apiUpload('/seller/me/documents', fd);
      await refresh();
      toast.success('Document uploaded. Only ThreadKart admins can see it.');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async (id: string) => {
    try {
      await api(`/seller/me/documents/${id}`, { method: 'DELETE' });
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="font-sans text-base font-bold">Verification documents</h2>
        <p className="mt-1 text-sm text-muted">PDF, JPG or PNG up to 5 MB. Stored privately; never shown to buyers.</p>
      </div>
      {s.documents.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {s.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <FileText className="size-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{DOC_LABEL[d.documentType as keyof typeof DOC_LABEL] ?? d.documentType}</p>
                <p className="truncate text-xs text-muted">{d.fileName}{d.notes ? ` · ${d.notes}` : ''}</p>
              </div>
              <Badge tone={d.status === 'APPROVED' ? 'leaf' : d.status === 'REJECTED' ? 'madder' : 'haldi'}>{titleCase(d.status)}</Badge>
              {d.status === 'PENDING' && s.status !== 'SUSPENDED' && <button onClick={() => remove(d.id)} className="rounded p-1 text-muted hover:text-madder-700" aria-label={`Remove ${d.fileName}`}><Trash2 className="size-4" /></button>}
            </li>
          ))}
        </ul>
      )}
      {s.status !== 'SUSPENDED' && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <SelectField label="Document type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              {DOCUMENT_TYPES.map((t) => <option key={t} value={t}>{DOC_LABEL[t]}</option>)}
            </SelectField>
          </div>
          <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png" className="sr-only" id="doc-file" onChange={(e) => upload(e.target.files?.[0])} />
          <Button variant="secondary" icon={<Upload className="size-4" />} loading={busy} onClick={() => input.current?.click()}>Upload file</Button>
        </div>
      )}
    </Card>
  );
}
