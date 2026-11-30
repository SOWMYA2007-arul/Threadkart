import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { FileText, ShieldCheck, Users } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, ApiError, tokenStore } from '../../lib/api';
import { NotFoundPage } from '../../pages/StatusPages';
import { Chips, dateTime, PageHeader, Pager, ReasonInput, SearchBox, Table, titleCase, useDebounced } from '../dashboard/kit';
import { useAdminList, type SellerDetail, type SellerRow, type UserRow } from './api';

const SELLER_TONE = { PENDING: 'haldi', APPROVED: 'leaf', REJECTED: 'madder', SUSPENDED: 'madder' } as const;

/** Confirm dialog with an optional/required reason, shared by every admin decision. */
export function DecisionDialog({ title, body, confirmLabel, needsReason, danger, onConfirm, onClose }: { title: string; body?: React.ReactNode; confirmLabel: string; needsReason?: boolean; danger?: boolean; onConfirm: (reason?: string) => Promise<void>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (needsReason && !reason.trim()) return setError('A reason is required. It is shown to the person affected and kept in the audit log.');
    setBusy(true);
    try {
      await onConfirm(reason.trim() || undefined);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={title}>
      <div className="space-y-4">
        {body && <div className="text-sm text-muted">{body}</div>}
        <ReasonInput value={reason} onChange={setReason} required={needsReason} />
        {error && <p role="alert" className="text-sm text-madder-700">{error}</p>}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={danger ? 'accent' : 'primary'} onClick={go} loading={busy}>{confirmLabel}</Button></div>
      </div>
    </Dialog>
  );
}

// ============================================================================ sellers

export function AdminSellersPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') as SellerRow['status'] | null;
  const page = Number(params.get('page')) || 1;
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, isPending, error } = useAdminList<SellerRow>('/sellers', { status, q: dq, page });
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Admin console" title="Sellers">Verify businesses before they can publish. Every decision is audited and the seller is notified.</PageHeader>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const).map((v) => ({ value: v, label: titleCase(v) }))} value={status} onChange={(v) => setParams(v ? { status: v } : {})} />
        <SearchBox value={q} onChange={setQ} placeholder="Business or email" />
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['Business', 'Type', 'GSTIN', 'Docs', 'Live listings', 'Joined', 'Status']} empty={data.items.length === 0 && <EmptyState icon={<ShieldCheck className="size-6" />} title="No sellers match" />}>
            {data.items.map((s) => (
              <tr key={s.id} className="hover:bg-cream/50">
                <td className="px-4 py-3">
                  <Link to={`/admin/sellers/${s.id}`} className="font-semibold text-neel-800 hover:underline">{s.businessName}</Link>
                  <span className="block text-xs text-muted">{s.email}{!s.emailVerified && ' · email unverified'}{s.isSample && ' · sample data'}</span>
                </td>
                <td className="px-4 py-3">{titleCase(s.sellerType)}</td>
                <td className="px-4 py-3 font-mono text-xs">{s.gstin ?? '—'}</td>
                <td className="px-4 py-3 tabular-nums">{s.documents}</td>
                <td className="px-4 py-3 tabular-nums">{s.activeProducts}</td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{new Date(s.createdAt).toLocaleDateString('en-IN')}</td>
                <td className="px-4 py-3"><Badge tone={SELLER_TONE[s.status]}>{titleCase(s.status)}</Badge></td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={(p) => setParams({ ...(status ? { status } : {}), page: String(p) })} />
        </>
      )}
    </div>
  );
}

/** Documents need the Bearer token, so they are fetched, then opened from a blob URL (local) or a short-lived signed URL (Cloudinary). */
async function openDocument(sellerId: string, docId: string) {
  const win = window.open('', '_blank');
  try {
    const res = await fetch(`/api/v1/admin/sellers/${sellerId}/documents/${docId}?link=1`, { headers: { Authorization: `Bearer ${tokenStore.get()}` } });
    if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : 'Could not open the document');
    const url = res.headers.get('content-type')?.includes('application/json') ? ((await res.json()) as { url: string }).url : URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.href = url;
  } catch (err) {
    win?.close();
    toast.error((err as Error).message);
  }
}

export function AdminSellerDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data: s, isPending, error } = useQuery({ queryKey: ['admin', 'seller', id], queryFn: () => api<{ seller: SellerDetail }>(`/admin/sellers/${id}`).then((r) => r.seller) });
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT' | 'SUSPEND' | 'REINSTATE' | null>(null);
  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const actions = { PENDING: ['APPROVE', 'REJECT'], REJECTED: ['APPROVE'], APPROVED: ['SUSPEND'], SUSPENDED: ['REINSTATE'] }[s.status] as NonNullable<typeof decision>[];
  const cfg = {
    APPROVE: { label: 'Approve business', danger: false, reason: false, body: 'They can then submit listings for review. Pending documents are marked approved.' },
    REJECT: { label: 'Reject application', danger: true, reason: true, body: 'The reason is emailed to the applicant.' },
    SUSPEND: { label: 'Suspend seller', danger: true, reason: true, body: 'All their listings are hidden immediately and they can’t make changes. Existing orders stay visible.' },
    REINSTATE: { label: 'Reinstate seller', danger: false, reason: false, body: 'Their approved listings become visible again.' },
  };
  return (
    <div className="space-y-6">
      <PageHeader eyebrow={<Link to="/admin/sellers" className="hover:underline">← Sellers</Link>} title={s.businessName} actions={<Badge tone={SELLER_TONE[s.status]}>{titleCase(s.status)}</Badge>}>
        {titleCase(s.sellerType)} · applied {dateTime(s.createdAt)}{s.isSample && ' · fictional sample seller'}
      </PageHeader>
      {s.rejectionReason && <Alert tone="warning" title={s.status === 'SUSPENDED' ? 'Suspension reason' : 'Rejection reason'}>{s.rejectionReason}</Alert>}
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => <Button key={a} variant={cfg[a].danger ? 'danger' : 'primary'} onClick={() => setDecision(a)}>{cfg[a].label}</Button>)}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="space-y-3 p-5 text-sm">
          <h2 className="font-sans text-base font-bold">Business</h2>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2">
            <dt className="text-muted">GSTIN</dt><dd className="font-mono">{s.gstin ?? <span className="font-sans text-madder-700">Not provided</span>}</dd>
            <dt className="text-muted">Location</dt><dd>{s.displayLocation ?? '—'}</dd>
            <dt className="text-muted">Owner</dt><dd>{s.owner.name}</dd>
            <dt className="text-muted">Email</dt><dd>{s.owner.email} {s.owner.emailVerified ? <Badge tone="leaf">Verified</Badge> : <Badge tone="haldi">Unverified</Badge>}</dd>
            <dt className="text-muted">Phone</dt><dd>{s.owner.phone ?? '—'}</dd>
            <dt className="text-muted">Listings</dt><dd>{Object.entries(s.productCounts).map(([k, n]) => `${n} ${titleCase(k).toLowerCase()}`).join(' · ') || 'None'}</dd>
          </dl>
          {s.description && <p className="border-t border-line pt-3 text-muted">{s.description}</p>}
          <p className="text-xs text-muted">Check the GSTIN on the official GST portal before approving. ThreadKart does not verify it automatically yet.</p>
        </Card>
        <Card className="p-5 text-sm">
          <h2 className="font-sans text-base font-bold">Verification documents</h2>
          <p className="mt-1 text-xs text-muted">Opening a document is recorded in the audit log.</p>
          {s.documents.length === 0 ? <p className="mt-4 text-muted">No documents uploaded yet.</p> : (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
              {s.documents.map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                  <FileText className="size-4 text-muted" />
                  <div className="min-w-0 flex-1"><p className="font-semibold">{titleCase(d.documentType)}</p><p className="truncate text-xs text-muted">{d.fileName} · {new Date(d.createdAt).toLocaleDateString('en-IN')}</p></div>
                  <Badge tone={d.status === 'APPROVED' ? 'leaf' : 'haldi'}>{titleCase(d.status)}</Badge>
                  <Button size="sm" variant="secondary" onClick={() => openDocument(s.id, d.id)}>Open</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {decision && (
        <DecisionDialog title={cfg[decision].label} body={cfg[decision].body} confirmLabel={cfg[decision].label} needsReason={cfg[decision].reason} danger={cfg[decision].danger} onClose={() => setDecision(null)}
          onConfirm={async (reason) => {
            await api(`/admin/sellers/${s.id}/decision`, { method: 'POST', body: { decision, reason } });
            await qc.invalidateQueries({ queryKey: ['admin'] });
            toast.success('Decision saved and the seller notified.');
          }} />
      )}
    </div>
  );
}

// ============================================================================ users

export function AdminUsersPage() {
  const qc = useQueryClient();
  const [role, setRole] = useState<UserRow['role'] | null>(null);
  const [status, setStatus] = useState<'ACTIVE' | 'SUSPENDED' | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, isPending, error } = useAdminList<UserRow>('/users', { role, status, q: dq, page });
  const [acting, setActing] = useState<{ u: UserRow; decision: 'SUSPEND' | 'REACTIVATE' } | null>(null);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Admin console" title="Users">Suspending an account signs it out everywhere. Someone locked out? Send them a password reset link; admins never see or set passwords. Admin accounts are managed with the create-admin script.</PageHeader>
      <div className="flex flex-wrap items-center gap-3">
        <Chips options={(['CUSTOMER', 'SELLER', 'ADMIN'] as const).map((v) => ({ value: v, label: titleCase(v) + 's' }))} value={role} onChange={(v) => { setRole(v); setPage(1); }} allLabel="All roles" />
        <Chips options={[{ value: 'ACTIVE' as const, label: 'Active' }, { value: 'SUSPENDED' as const, label: 'Suspended' }]} value={status} onChange={(v) => { setStatus(v); setPage(1); }} allLabel="Any status" />
        <div className="ml-auto"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Name or email" /></div>
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['User', 'Role', 'Orders', 'Joined', 'Last sign-in', 'Status', '']} empty={data.items.length === 0 && <EmptyState icon={<Users className="size-6" />} title="No users match" />}>
            {data.items.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3"><p className="font-semibold">{u.fullName}</p><p className="text-xs text-muted">{u.email}{!u.emailVerified && ' · unverified'}</p></td>
                <td className="px-4 py-3">{titleCase(u.role)}</td>
                <td className="px-4 py-3 tabular-nums">{u.orders}</td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{new Date(u.createdAt).toLocaleDateString('en-IN')}</td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{u.lastLoginAt ? dateTime(u.lastLoginAt) : 'Never'}</td>
                <td className="px-4 py-3"><Badge tone={u.status === 'ACTIVE' ? 'leaf' : u.status === 'SUSPENDED' ? 'madder' : 'neutral'}>{titleCase(u.status)}</Badge>{u.suspendedReason && <p className="mt-1 max-w-48 text-xs text-muted">{u.suspendedReason}</p>}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-col items-end gap-1.5">
                    {u.role !== 'ADMIN' && u.status === 'ACTIVE' && <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => setResetFor(u)}>Reset password</Button>}
                    {u.role !== 'ADMIN' && u.status === 'ACTIVE' && <Button size="sm" variant="danger" onClick={() => setActing({ u, decision: 'SUSPEND' })}>Suspend</Button>}
                    {u.role !== 'ADMIN' && u.status === 'SUSPENDED' && <Button size="sm" variant="secondary" onClick={() => setActing({ u, decision: 'REACTIVATE' })}>Reactivate</Button>}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
        </>
      )}
      {resetFor && <PasswordResetDialog user={resetFor} onClose={() => setResetFor(null)} />}
      {acting && (
        <DecisionDialog title={`${acting.decision === 'SUSPEND' ? 'Suspend' : 'Reactivate'} ${acting.u.fullName}?`} confirmLabel={acting.decision === 'SUSPEND' ? 'Suspend account' : 'Reactivate'} danger={acting.decision === 'SUSPEND'} needsReason={acting.decision === 'SUSPEND'}
          body={acting.decision === 'SUSPEND' ? 'They are signed out on every device and can’t sign in until reactivated.' : undefined} onClose={() => setActing(null)}
          onConfirm={async (reason) => {
            await api(`/admin/users/${acting.u.id}/action`, { method: 'POST', body: { decision: acting.decision, reason } });
            await qc.invalidateQueries({ queryKey: ['admin', '/users'] });
            toast.success('Account updated');
          }} />
      )}
    </div>
  );
}

/** Sends a single-use reset link. Development has no email delivery, so the API returns the link and we show it. */
function PasswordResetDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ resetUrl?: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setSent(await api<{ ok: true; resetUrl?: string }>(`/admin/users/${user.id}/password-reset`, { method: 'POST' }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Reset password for ${user.fullName}?`}>
      {sent ? (
        <div className="space-y-4">
          <Alert tone="success">A reset link was sent to {user.email}. It works once and expires in 24 hours. Their current password keeps working until they choose a new one.</Alert>
          {sent.resetUrl && (
            <div className="space-y-2 text-sm">
              <p className="text-muted">Development only (no email is sent here): open this link to set the new password.</p>
              <p className="rounded-lg bg-cream-200 p-3 font-mono text-xs break-all">{sent.resetUrl}</p>
              <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(sent.resetUrl!); toast.success('Link copied'); }}>Copy link</Button>
            </div>
          )}
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">We’ll email {user.email} a single-use link to choose a new password. You never see their password, and this is recorded in the audit log.</p>
          {error && <p role="alert" className="text-sm text-madder-700">{error}</p>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={send} loading={busy}>Send reset link</Button></div>
        </div>
      )}
    </Dialog>
  );
}
