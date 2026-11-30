import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { ExternalLink, FolderTree, PackageSearch, Plus, Star } from 'lucide-react';
import { categoryInputSchema, UNIT_LABEL } from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { SelectField, TextField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, ApiError } from '../../lib/api';
import { formatINR, productPath } from '../../lib/format';
import { NotFoundPage } from '../../pages/StatusPages';
import { Chips, dateTime, PageHeader, Pager, SearchBox, Table, titleCase, useDebounced } from '../dashboard/kit';
import { PRODUCT_STATUS_UI, type EditableProduct, type ProductStatus } from '../seller/api';
import type { CategoryNode, MatchItem, ProductCard as CardData } from '@threadkart/shared';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useAdminList, type CategoryRow, type ModerationRow, type ReviewRow } from './api';
import { useCategories } from '../catalogue/api';
import { DecisionDialog } from './PeoplePages';

const TABS = [
  { value: 'listings', label: 'Listings' },
  { value: 'reviews', label: 'Reviews' },
  { value: 'categories', label: 'Categories' },
  { value: 'matching', label: 'Match quality' },
] as const;

export function AdminCataloguePage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as (typeof TABS)[number]['value']) ?? 'listings';
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Admin console" title="Catalogue">Review listings before they go live, moderate held reviews and manage the category tree.</PageHeader>
      <Chips options={TABS} value={tab} onChange={(v) => setParams(v && v !== 'listings' ? { tab: v } : {})} allLabel={null} />
      {tab === 'listings' && <Listings />}
      {tab === 'reviews' && <Reviews />}
      {tab === 'categories' && <Categories />}
      {tab === 'matching' && <MatchQuality />}
    </div>
  );
}

function Listings() {
  const [status, setStatus] = useState<ProductStatus>('PENDING_REVIEW');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, isPending, error } = useAdminList<ModerationRow>('/products', { status, q: dq, page });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={(['PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'DRAFT', 'ARCHIVED'] as const).map((v) => ({ value: v, label: PRODUCT_STATUS_UI[v].label }))} value={status} onChange={(v) => { if (v) { setStatus(v); setPage(1); } }} allLabel={null} />
        <SearchBox value={q} onChange={setQ} placeholder="Listing or seller" />
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['Listing', 'Seller', 'Category', 'Photos', status === 'ACTIVE' ? 'Published' : 'Submitted']} empty={data.items.length === 0 && <EmptyState icon={<PackageSearch className="size-6" />} title={status === 'PENDING_REVIEW' ? 'Review queue is clear' : 'Nothing here'} />}>
            {data.items.map((p) => (
              <tr key={p.id} className="hover:bg-cream/50">
                <td className="px-4 py-3">
                  <Link to={`/admin/catalogue/products/${p.id}`} className="flex items-center gap-3 font-semibold text-neel-800 hover:underline">
                    {p.image ? <img src={p.image} alt="" className="size-11 rounded-md object-cover" /> : <span className="size-11 rounded-md bg-cream-200" />}
                    <span className="line-clamp-2">{p.name}</span>
                  </Link>
                  {p.rejectionReason && <p className="mt-1 text-xs text-madder-700">{p.rejectionReason}</p>}
                </td>
                <td className="px-4 py-3">{p.seller}</td>
                <td className="px-4 py-3">{p.category}</td>
                <td className="px-4 py-3 tabular-nums">{p.images}</td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{(status === 'ACTIVE' ? p.publishedAt : p.submittedAt) ? dateTime((status === 'ACTIVE' ? p.publishedAt : p.submittedAt)!) : '—'}</td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
        </>
      )}
    </>
  );
}

/** Read-only preview of what the buyer will see, with the moderation decision. */
export function AdminProductReviewPage() {
  const categories = useCategories();
  const { id } = useParams();
  const qc = useQueryClient();
  const { data: p, isPending, error } = useQuery({ queryKey: ['admin', 'product', id], queryFn: () => api<{ product: EditableProduct }>(`/admin/products/${id}`).then((r) => r.product) });
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT' | 'TAKEDOWN' | null>(null);
  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const i = p.input;
  const u = UNIT_LABEL[i.priceUnit ?? 'METRE'];
  const checklist = [
    { ok: p.images.length >= 2, text: `${p.images.length} photo${p.images.length === 1 ? '' : 's'} (2+ recommended)` },
    { ok: i.description.length >= 120, text: 'Description explains feel, drape and use' },
    { ok: Boolean(i.gsm), text: 'GSM given' },
    { ok: i.variants.every((v) => v.widthInches || i.priceUnit !== 'METRE'), text: 'Width given for every colour' },
    { ok: i.variants.every((v) => !v.mrp || Number(v.mrp) <= Number(v.basePrice) * 3), text: 'MRP not inflated (≤ 3× price)' },
  ];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow={<Link to="/admin/catalogue" className="hover:underline">← Catalogue</Link>} title={i.name} actions={<Badge tone={PRODUCT_STATUS_UI[p.status].tone}>{PRODUCT_STATUS_UI[p.status].label}</Badge>}>
        by <Link className="font-semibold hover:underline" to={`/admin/sellers?q=${encodeURIComponent(p.seller.name)}`}>{p.seller.name}</Link>{p.submittedAt && ` · submitted ${dateTime(p.submittedAt)}`}
      </PageHeader>
      <div className="flex flex-wrap gap-2">
        {p.status === 'PENDING_REVIEW' && <><Button onClick={() => setDecision('APPROVE')}>Approve &amp; publish</Button><Button variant="danger" onClick={() => setDecision('REJECT')}>Request changes</Button></>}
        {p.status === 'ACTIVE' && <><Button variant="danger" onClick={() => setDecision('TAKEDOWN')}>Take down</Button><a href={productPath(p)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-3 text-sm font-semibold text-neel-800 hover:underline">View live <ExternalLink className="size-4" /></a></>}
      </div>
      {p.rejectionReason && <Alert tone="warning" title="Last reason given">{p.rejectionReason}</Alert>}
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-6">
          <Card className="p-5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {p.images.map((img) => <a key={img.id} href={img.url} target="_blank" rel="noreferrer"><img src={img.url} alt={img.alt ?? ''} className="aspect-square w-full rounded-lg object-cover" /></a>)}
              {p.images.length === 0 && <p className="text-sm text-muted">No photos.</p>}
            </div>
            <p className="mt-4 text-sm leading-relaxed whitespace-pre-line">{i.description}</p>
          </Card>
          <Card className="overflow-x-auto p-5">
            <h2 className="font-sans text-base font-bold">Colours &amp; prices</h2>
            <table className="mt-3 w-full text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="py-1">Colour</th><th>Price</th><th>MRP</th><th>Min / step</th><th>Width</th><th>Tiers</th><th>Stock</th></tr></thead>
              <tbody className="divide-y divide-line">
                {i.variants.map((v) => (
                  <tr key={v.id} className={v.isActive === false ? 'opacity-50' : ''}>
                    <td className="py-2"><span className="mr-2 inline-block size-3 rounded-full align-middle" style={{ background: v.colourHex }} />{v.colourName}</td>
                    <td className="tabular-nums">{formatINR(Number(v.basePrice))}/{u}</td>
                    <td className="tabular-nums">{v.mrp ? formatINR(Number(v.mrp)) : '—'}</td>
                    <td className="tabular-nums">{v.moq} / {v.qtyStep}</td>
                    <td>{v.widthInches ? `${v.widthInches}"` : '—'}</td>
                    <td className="text-xs">{(v.tiers ?? []).map((t) => `${t.minQuantity}+ @ ${formatINR(Number(t.unitPrice))}`).join(', ') || '—'}</td>
                    <td className="tabular-nums">{p.stock[v.id]?.onHand ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
        <div className="space-y-6">
          <Card className="p-5 text-sm">
            <h2 className="font-sans text-base font-bold">Specification</h2>
            <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-y-1.5">
              <dt className="text-muted">Material</dt><dd>{titleCase(i.material)}</dd>
              <dt className="text-muted">Composition</dt><dd>{i.fibres.map((f) => `${f.percentage}% ${f.fibre}`).join(', ')}</dd>
              <dt className="text-muted">Pattern</dt><dd>{titleCase(i.pattern)}</dd>
              <dt className="text-muted">Weave</dt><dd>{i.weaveType ? titleCase(i.weaveType) : '—'}</dd>
              <dt className="text-muted">GSM</dt><dd>{i.gsm ?? '—'}</dd>
              <dt className="text-muted">Category</dt><dd>{categoryName(categories.data, i.categorySlug)}</dd>
              <dt className="text-muted">Best for</dt><dd>{[...(i.usageTags ?? []), ...(i.occasionTags ?? [])].map(titleCase).join(', ') || '—'}</dd>
              <dt className="text-muted">Selling</dt><dd>{[i.retail && 'Retail', i.wholesale && 'Wholesale'].filter(Boolean).join(' + ')}</dd>
            </dl>
          </Card>
          <Card className="p-5 text-sm">
            <h2 className="font-sans text-base font-bold">Quick checks</h2>
            <ul className="mt-3 space-y-1.5">{checklist.map((c) => <li key={c.text} className={c.ok ? 'text-leaf-700' : 'text-haldi-700'}>{c.ok ? '✓' : '!'} {c.text}</li>)}</ul>
            <p className="mt-3 text-xs text-muted">Also check that photos match the description and carry no contact details or watermarks of other brands.</p>
          </Card>
        </div>
      </div>
      {decision && (
        <DecisionDialog
          title={{ APPROVE: 'Publish this listing?', REJECT: 'Request changes', TAKEDOWN: 'Take this listing down?' }[decision]}
          confirmLabel={{ APPROVE: 'Approve & publish', REJECT: 'Send back to seller', TAKEDOWN: 'Take down' }[decision]}
          needsReason={decision !== 'APPROVE'} danger={decision !== 'APPROVE'}
          body={decision === 'APPROVE' ? 'It becomes visible in search and collections immediately.' : 'The seller sees this reason on the listing.'}
          onClose={() => setDecision(null)}
          onConfirm={async (reason) => {
            await api(`/admin/products/${p.id}/decision`, { method: 'POST', body: { decision, reason } });
            await qc.invalidateQueries({ queryKey: ['admin'] });
            toast.success('Decision saved; the seller has been notified.');
          }}
        />
      )}
    </div>
  );
}

function Reviews() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useAdminList<ReviewRow>('/reviews', { status, page });
  const decide = async (id: string, decision: 'APPROVE' | 'REJECT') => {
    try {
      await api(`/admin/reviews/${id}/decision`, { method: 'POST', body: { decision } });
      await qc.invalidateQueries({ queryKey: ['admin'] });
      toast.success(decision === 'APPROVE' ? 'Review published' : 'Review rejected');
    } catch (err) {
      toast.error((err as Error).message);
    }
  };
  return (
    <>
      <Chips options={(['PENDING', 'APPROVED', 'REJECTED'] as const).map((v) => ({ value: v, label: v === 'PENDING' ? 'Held' : titleCase(v) }))} value={status} onChange={(v) => { if (v) { setStatus(v); setPage(1); } }} allLabel={null} />
      <p className="text-sm text-muted">Reviews are held automatically when they contain links or blocked words. Only verified buyers can review.</p>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : data.items.length === 0 ? <Card><EmptyState icon={<Star className="size-6" />} title="Nothing to moderate" /></Card> : (
        <ul className="space-y-3">
          {data.items.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 text-sm">
                  <p><span className="font-semibold text-haldi-700" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-line">{'★'.repeat(5 - r.rating)}</span></span> {r.title && <strong className="ml-1">{r.title}</strong>}</p>
                  <p className="mt-1 whitespace-pre-line">{r.body}</p>
                  <p className="mt-2 text-xs text-muted">{r.author} on <Link to={`/admin/catalogue/products/${r.productId}`} className="underline">{r.product}</Link> · {dateTime(r.createdAt)}</p>
                </div>
                {r.status === 'PENDING' && <div className="flex gap-2"><Button size="sm" onClick={() => decide(r.id, 'APPROVE')}>Publish</Button><Button size="sm" variant="danger" onClick={() => decide(r.id, 'REJECT')}>Reject</Button></div>}
              </div>
            </Card>
          ))}
        </ul>
      )}
      {data && <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />}
    </>
  );
}

function Categories() {
  const { data, isPending, error } = useQuery({ queryKey: ['admin', 'categories'], queryFn: () => api<{ items: CategoryRow[] }>('/admin/categories').then((r) => r.items) });
  const [editing, setEditing] = useState<CategoryRow | 'new' | null>(null);
  if (isPending) return <PageLoader />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const roots = data.filter((c) => !c.parentSlug);
  return (
    <>
      <div className="flex justify-between gap-3">
        <p className="text-sm text-muted">Two levels deep. GST rate applies to products in the category (prices are GST-inclusive).</p>
        <Button size="sm" onClick={() => setEditing('new')} icon={<Plus className="size-4" />}>New category</Button>
      </div>
      <Table head={['Category', 'Slug', 'GST', 'Products', 'Status', '']} empty={data.length === 0 && <EmptyState icon={<FolderTree className="size-6" />} title="No categories" />}>
        {roots.flatMap((root) => [root, ...data.filter((c) => c.parentSlug === root.slug)]).map((c) => (
          <tr key={c.id}>
            <td className={`px-4 py-2.5 ${c.parentSlug ? 'pl-10 text-ink' : 'font-semibold'}`}>{c.parentSlug && <span className="mr-1 text-muted">└</span>}{c.name}</td>
            <td className="px-4 py-2.5 font-mono text-xs">{c.slug}</td>
            <td className="px-4 py-2.5 tabular-nums">{c.taxRate}%</td>
            <td className="px-4 py-2.5 tabular-nums">{c.products}</td>
            <td className="px-4 py-2.5">{c.isActive ? <Badge tone="leaf">Active</Badge> : <Badge>Hidden</Badge>}</td>
            <td className="px-4 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => setEditing(c)}>Edit</Button></td>
          </tr>
        ))}
      </Table>
      {editing && <CategoryDialog cat={editing === 'new' ? null : editing} roots={roots.filter((r) => editing === 'new' || r.slug !== editing.slug)} onClose={() => setEditing(null)} />}
    </>
  );
}

function CategoryDialog({ cat, roots, onClose }: { cat: CategoryRow | null; roots: CategoryRow[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: cat?.name ?? '', parentSlug: cat?.parentSlug ?? '', description: cat?.description ?? '', taxRate: String(cat?.taxRate ?? 5), sortOrder: String(cat?.sortOrder ?? 0), isActive: cat?.isActive ?? true });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const parsed = categoryInputSchema.safeParse(f);
    if (!parsed.success) return setErr(parsed.error.issues[0]!.message);
    setBusy(true);
    try {
      await api(cat ? `/admin/categories/${cat.slug}` : '/admin/categories', { method: cat ? 'PUT' : 'POST', body: parsed.data });
      await qc.invalidateQueries({ queryKey: ['admin', 'categories'] });
      await qc.invalidateQueries({ queryKey: ['categories'] });
      toast.success('Category saved');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={cat ? `Edit ${cat.name}` : 'New category'}>
      <div className="space-y-4">
        <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <SelectField label="Parent" value={f.parentSlug} onChange={(e) => setF({ ...f, parentSlug: e.target.value })}>
          <option value="">None (top level)</option>
          {roots.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
        </SelectField>
        <div className="grid grid-cols-2 gap-3">
          <SelectField label="GST rate" value={f.taxRate} onChange={(e) => setF({ ...f, taxRate: e.target.value })}>{['0', '5', '12', '18', '28'].map((r) => <option key={r} value={r}>{r}%</option>)}</SelectField>
          <TextField label="Sort order" type="number" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} />
        </div>
        <TextField label="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} optional />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} className="size-4 accent-neel-800" /> Visible in the storefront</label>
        {err && <p role="alert" className="text-sm text-madder-700">{err}</p>}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={save} loading={busy}>Save</Button></div>
      </div>
    </Dialog>
  );
}

// ============================================================================ match quality (labels for evaluating matching)

function MatchQuality() {
  const qc = useQueryClient();
  const [task, setTask] = useState<'complements' | 'similar'>('complements');
  const [done, setDone] = useState<Record<string, 'GOOD' | 'POOR'>>({});
  const queue = useQuery({
    queryKey: ['admin', 'matching', 'queue', task],
    queryFn: () => api<{ anchor: CardData | null; anchorColour: string | null; candidates: MatchItem[] }>(`/admin/matching/queue?task=${task}`),
    refetchOnWindowFocus: false,
  });
  const stats = useQuery({ queryKey: ['admin', 'matching', 'stats'], queryFn: () => api<{ items: { task: string; good: number; total: number; precision: number | null }[] }>('/admin/matching/stats') });
  const label = async (m: MatchItem, value: 'GOOD' | 'POOR') => {
    const anchor = queue.data?.anchor;
    if (!anchor) return;
    try {
      await api('/admin/matching/labels', { method: 'POST', body: { sourceProductId: anchor.id, candidateProductId: m.product.id, label: value, ...(task === 'complements' && m.role ? { role: m.role.slice(0, 40) } : {}) } });
      setDone((d) => ({ ...d, [m.product.id]: value }));
      void qc.invalidateQueries({ queryKey: ['admin', 'matching', 'stats'] });
    } catch (err) {
      toast.error((err as Error).message);
    }
  };
  const next = () => {
    setDone({});
    void queue.refetch();
  };
  const s = stats.data?.items.find((x) => x.task === task);
  const a = queue.data?.anchor;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={[{ value: 'complements', label: 'Pairs well with' }, { value: 'similar', label: 'More like this' }] as const} value={task} onChange={(v) => { if (v) { setTask(v); setDone({}); } }} allLabel={null} />
        <p className="text-sm text-muted">{s ? <>Labelled <strong className="text-ink">{s.total}</strong> suggestions; staff judged <strong className="text-ink">{s.precision !== null ? Math.round(s.precision * 100) : 0}%</strong> GOOD.</> : 'No labels yet.'}</p>
      </div>
      <p className="text-sm text-muted">Judge each suggestion as a shopper would: {task === 'complements' ? 'would you make these together in the stated role?' : 'would you accept it instead of the anchor for the same use?'} Labels are stored in <code>match_labels</code> and used by <code>python -m matching.evaluate</code> to measure and re-tune matching.</p>
      {queue.isPending ? <PageLoader /> : queue.error ? <Alert tone="warning">{(queue.error as Error).message}</Alert> : !a ? (
        <Card className="p-0"><EmptyState icon={<PackageSearch className="size-6" />} title="Nothing left to label">Every suggestion we tried is already labelled.</EmptyState></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[16rem_1fr]">
          <Card className="space-y-2 p-4 text-sm">
            <p className="text-xs font-bold tracking-wider text-muted uppercase">Anchor</p>
            {a.image && <img src={a.image.url} alt="" className="aspect-square w-full rounded-lg object-cover" />}
            <p className="font-semibold">{a.name}</p>
            <p className="text-muted">{titleCase(a.material)} · {titleCase(a.pattern)}{a.gsm ? ` · ${a.gsm} GSM` : ''} · {formatINR(a.priceMin)}</p>
            {task === 'complements' && queue.data?.anchorColour && <p className="text-muted">Matched to <strong className="text-ink">{queue.data.anchorColour}</strong></p>}
            <Button size="sm" variant="secondary" onClick={next} className="w-full">Next anchor</Button>
          </Card>
          <ul className="grid grid-cols-2 gap-4 xl:grid-cols-3">
            {queue.data!.candidates.map((m) => (
              <li key={m.product.id}>
                <Card className={done[m.product.id] ? (done[m.product.id] === 'GOOD' ? 'ring-2 ring-leaf-500' : 'ring-2 ring-madder-500') : ''}>
                  {m.product.image && <img src={m.product.image.url} alt="" className="aspect-[4/3] w-full rounded-t-xl object-cover" />}
                  <div className="space-y-1.5 p-3 text-xs">
                    <p className="text-sm font-semibold">{m.product.name}</p>
                    {m.role && <p className="font-semibold text-neel-800">{m.role}{m.colour ? ` in ${m.colour}` : ''}</p>}
                    <ul className="space-y-0.5 text-muted">{m.reasons.map((r) => <li key={r.code}>· {r.text}</li>)}</ul>
                    <div className="flex gap-2 pt-1">
                      <Button size="sm" variant={done[m.product.id] === 'GOOD' ? 'primary' : 'secondary'} onClick={() => label(m, 'GOOD')} icon={<ThumbsUp className="size-4" />}>Good</Button>
                      <Button size="sm" variant={done[m.product.id] === 'POOR' ? 'danger' : 'secondary'} onClick={() => label(m, 'POOR')} icon={<ThumbsDown className="size-4" />}>Poor</Button>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function categoryName(tree: CategoryNode[] | undefined, slug: string): string {
  for (const c of tree ?? []) {
    if (c.slug === slug) return c.name;
    const child = c.children.find((x) => x.slug === slug);
    if (child) return `${c.name} › ${child.name}`;
  }
  return slug;
}
