import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { Archive, ExternalLink, ImagePlus, Package, Plus, RotateCcw, Send, Star, Trash2, X } from 'lucide-react';
import {
  COLOUR_FAMILIES, COLOUR_FAMILY_HEX, MATERIALS, OCCASION_TAGS, PATTERNS, PRICE_UNITS, productInputSchema, UNIT_LABEL, USAGE_TAGS, WEAVE_TYPES,
  type ProductInputParsed,
} from '@threadkart/shared';
import { Button, ButtonLink } from '../../components/ui/Button';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { SelectField, TextField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, apiUpload, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatINR, productPath } from '../../lib/format';
import { NotFoundPage } from '../../pages/StatusPages';
import { useCategories } from '../catalogue/api';
import { Chips, PageHeader, SearchBox, Table, titleCase, useDebounced } from '../dashboard/kit';
import { PRODUCT_STATUS_UI, useEditableProduct, useSellerMe, useSellerProducts, type EditableProduct, type ProductStatus } from './api';

// ============================================================================ list

const STATUS_CHIPS = (['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED'] as const).map((value) => ({ value, label: PRODUCT_STATUS_UI[value].label }));

export function SellerProductsPage() {
  const [status, setStatus] = useState<ProductStatus | null>(null);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { data, isPending, error } = useSellerProducts(status, dq);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Seller dashboard" title="Products" actions={<ButtonLink to="/seller/products/new"><Plus className="size-4" /> New listing</ButtonLink>}>
        Drafts are private. Submitted listings are reviewed by ThreadKart before they go live.
      </PageHeader>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={STATUS_CHIPS} value={status} onChange={setStatus} counts={data?.counts} />
        <SearchBox value={q} onChange={setQ} placeholder="Search your listings" />
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <Table
          head={['Listing', 'Status', 'From', 'Colours', 'Available', 'Updated']}
          empty={data.items.length === 0 && <EmptyState icon={<Package className="size-6" />} title="No listings here" action={<ButtonLink to="/seller/products/new">Create a listing</ButtonLink>} />}
        >
          {data.items.map((p) => (
            <tr key={p.id} className="hover:bg-cream/50">
              <td className="px-4 py-3">
                <Link to={`/seller/products/${p.id}`} className="flex items-center gap-3 font-semibold hover:text-neel-800">
                  {p.image ? <img src={p.image} alt="" className="size-11 rounded-md object-cover" /> : <span className="flex size-11 items-center justify-center rounded-md bg-cream-200 text-muted"><ImagePlus className="size-4" /></span>}
                  <span className="min-w-0"><span className="line-clamp-1">{p.name}</span><span className="block text-xs font-normal text-muted">{p.category}</span></span>
                </Link>
                {p.status === 'REJECTED' && p.rejectionReason && <p className="mt-1 text-xs text-madder-700">{p.rejectionReason}</p>}
              </td>
              <td className="px-4 py-3"><Badge tone={PRODUCT_STATUS_UI[p.status].tone}>{PRODUCT_STATUS_UI[p.status].label}</Badge></td>
              <td className="px-4 py-3 tabular-nums">{p.priceMin !== null ? `${formatINR(p.priceMin)}/${UNIT_LABEL[p.priceUnit]}` : '—'}</td>
              <td className="px-4 py-3 tabular-nums">{p.variants}</td>
              <td className="px-4 py-3 tabular-nums">{p.available.toLocaleString('en-IN')} {UNIT_LABEL[p.priceUnit]}</td>
              <td className="px-4 py-3 whitespace-nowrap text-muted">{new Date(p.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

// ============================================================================ editor

/** Editor state uses the schema's parsed shape (numbers are numbers); it is re-validated with zod before saving. */
type ProductInput = ProductInputParsed;
type VariantInput = ProductInputParsed['variants'][number];

const newVariant = (): VariantInput => ({ colourName: '', colourHex: '#1f2a5a', colourFamily: 'BLUE', basePrice: '' as unknown as number, moq: 1, qtyStep: 0.5, lowStockThreshold: 10, initialStock: 0, isActive: true, tiers: [], designName: undefined, sizeLabel: undefined, packLabel: undefined });
const blank = (): ProductInput => ({
  name: '', categorySlug: '', description: '', material: 'COTTON', pattern: 'SOLID', usageTags: [], occasionTags: [], priceUnit: 'METRE', retail: true, wholesale: false,
  fibres: [{ fibre: 'Cotton', percentage: 100 }], variants: [newVariant()], texture: undefined, careInstructions: undefined, shippingInfo: undefined,
});

type Errors = Record<string, string>;
const issuesToErrors = (issues: { path: PropertyKey[] | string; message: string }[]): Errors =>
  Object.fromEntries(issues.map((i) => [Array.isArray(i.path) ? i.path.join('.') : i.path, i.message]).reverse());

export function ProductEditorPage() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const { data, isPending, error } = useEditableProduct(isNew ? undefined : id);
  if (!isNew && isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  return <Editor key={data?.id ?? 'new'} product={data} />;
}

function Editor({ product }: { product?: EditableProduct }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useSellerMe();
  const { data: categories } = useCategories();
  const [form, setForm] = useState<ProductInput>(() => (product ? structuredClone(product.input) : blank()));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const dirty = useRef(false);
  const status = product?.status ?? 'DRAFT';
  const locked = status === 'ARCHIVED' || me?.status === 'SUSPENDED';

  useEffect(() => {
    document.title = `${product ? product.input.name : 'New listing'} · Seller · ThreadKart`;
    const warn = (e: BeforeUnloadEvent) => dirty.current && e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [product]);

  const set = <K extends keyof ProductInput>(k: K, v: ProductInput[K]) => {
    dirty.current = true;
    setForm((f) => ({ ...f, [k]: v }));
  };
  const setVariant = (i: number, patch: Partial<VariantInput>) => set('variants', form.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  const fibreSum = form.fibres.reduce((s, f) => s + (Number(f.percentage) || 0), 0);

  const save = async (): Promise<string | null> => {
    setFormError(null);
    const parsed = productInputSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(issuesToErrors(parsed.error.issues));
      setFormError('Please fix the highlighted fields.');
      requestAnimationFrame(() => document.querySelector('[aria-invalid="true"], [data-error]')?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
      return null;
    }
    setErrors({});
    setBusy('save');
    try {
      const res = product
        ? await api<{ product: EditableProduct }>(`/seller/products/${product.id}`, { method: 'PUT', body: form })
        : await api<{ product: EditableProduct }>('/seller/products', { method: 'POST', body: form });
      dirty.current = false;
      qc.setQueryData(['seller', 'product', res.product.id], res.product);
      void qc.invalidateQueries({ queryKey: ['seller', 'products'] });
      void qc.invalidateQueries({ queryKey: ['seller', 'inventory'] });
      if (!product) {
        toast.success('Draft saved. Now add photos.');
        navigate(`/seller/products/${res.product.id}#photos`, { replace: true });
      } else {
        setForm(structuredClone(res.product.input));
        toast.success('Changes saved');
      }
      return res.product.id;
    } catch (err) {
      if (err instanceof ApiError && err.details.length) {
        setErrors(issuesToErrors(err.details));
        setFormError(err.message);
      } else setFormError((err as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const action = async (a: 'submit' | 'archive' | 'restore') => {
    if (!product) return;
    if (a === 'submit' && dirty.current && !(await save())) return;
    setBusy(a);
    try {
      const res = await api<{ product: EditableProduct }>(`/seller/products/${product.id}/${a}`, { method: 'POST' });
      qc.setQueryData(['seller', 'product', product.id], res.product);
      void qc.invalidateQueries({ queryKey: ['seller', 'products'] });
      toast.success({ submit: 'Submitted for review. We’ll notify you once it’s checked.', archive: 'Listing archived and hidden from buyers.', restore: 'Restored as a draft.' }[a]);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const canSubmit = product && (status === 'DRAFT' || status === 'REJECTED');
  return (
    <div className="space-y-6 pb-24">
      <PageHeader
        eyebrow={<Link to="/seller/products" className="hover:underline">← Products</Link>}
        title={product ? product.input.name : 'New listing'}
        actions={<>
          <Badge tone={PRODUCT_STATUS_UI[status].tone}>{PRODUCT_STATUS_UI[status].label}</Badge>
          {status === 'ACTIVE' && product && <ButtonLink to={productPath(product)} variant="ghost" size="sm" target="_blank"><ExternalLink className="size-4" /> View live</ButtonLink>}
        </>}
      >
        {product && <>SKU prefix {Object.values(product.stock)[0]?.sku.split('-').slice(0, -1).join('-')}</>}
      </PageHeader>

      {status === 'REJECTED' && product?.rejectionReason && <Alert tone="error" title="Changes requested by ThreadKart">{product.rejectionReason} Edit the listing and submit it again.</Alert>}
      {status === 'PENDING_REVIEW' && <Alert tone="info" title="In review">You can still make corrections. Reviews usually take a working day.</Alert>}
      {status === 'ACTIVE' && <Alert tone="info">This listing is live. Price and detail changes apply immediately. Change stock from <Link className="font-semibold underline" to="/seller/inventory">Inventory</Link>.</Alert>}
      {status === 'ARCHIVED' && <Alert tone="warning" title="Archived" action={<Button size="sm" variant="secondary" loading={busy === 'restore'} onClick={() => action('restore')} icon={<RotateCcw className="size-4" />}>Restore</Button>}>Restore it as a draft to edit or relist.</Alert>}
      {me?.status === 'PENDING' && <Alert tone="info">Your business is still under review. Save drafts now; you can submit them once you’re approved.</Alert>}

      <fieldset disabled={locked} className="space-y-6">
        <Section title="Basics">
          <TextField label="Listing name" value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder="e.g. Indigo Dabu Hand Block Cotton" maxLength={200} />
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Category" value={form.categorySlug} onChange={(e) => set('categorySlug', e.target.value)} error={errors.categorySlug}>
              <option value="">Choose…</option>
              {categories?.map((c) => (
                <optgroup key={c.slug} label={c.name}>
                  {(c.children.length ? c.children : [c]).map((ch) => <option key={ch.slug} value={ch.slug}>{ch.name}</option>)}
                </optgroup>
              ))}
            </SelectField>
            <SelectField label="Main material" value={form.material} onChange={(e) => set('material', e.target.value as ProductInput['material'])} error={errors.material}>
              {MATERIALS.map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
            </SelectField>
            <SelectField label="Pattern" value={form.pattern} onChange={(e) => set('pattern', e.target.value as ProductInput['pattern'])}>
              {PATTERNS.map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
            </SelectField>
            <SelectField label="Weave / construction" value={form.weaveType ?? ''} onChange={(e) => set('weaveType', (e.target.value || undefined) as ProductInput['weaveType'])} optional>
              <option value="">Not specified</option>
              {WEAVE_TYPES.map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
            </SelectField>
            <TextField label="GSM (weight)" type="number" inputMode="numeric" value={form.gsm ?? ''} onChange={(e) => set('gsm', e.target.value === '' ? undefined : Number(e.target.value))} error={errors.gsm} optional hint="Grams per square metre. Helps buyers compare drape." />
            <TextField label="Texture / hand-feel" value={form.texture ?? ''} onChange={(e) => set('texture', e.target.value)} optional placeholder="e.g. Crisp, slubby" maxLength={60} />
          </div>
          <TextArea label="Description" value={form.description} onChange={(v) => set('description', v)} error={errors.description} rows={5} max={5000} hint="What it feels like, how it drapes, what it suits, any hand-made irregularities." />
        </Section>

        <Section title="Fibre composition" error={errors.fibres}>
          <div className="space-y-2">
            {form.fibres.map((f, i) => (
              <div key={i} className="flex items-center gap-2">
                <input aria-label={`Fibre ${i + 1}`} value={f.fibre} onChange={(e) => set('fibres', form.fibres.map((x, j) => (j === i ? { ...x, fibre: e.target.value } : x)))} placeholder="Fibre" className="h-10 flex-1 rounded-lg border border-line px-3 text-sm" />
                <input aria-label={`Fibre ${i + 1} percentage`} type="number" min={1} max={100} value={f.percentage} onChange={(e) => set('fibres', form.fibres.map((x, j) => (j === i ? { ...x, percentage: Number(e.target.value) } : x)))} className="h-10 w-24 rounded-lg border border-line px-3 text-right text-sm tabular-nums" />
                <span className="text-sm text-muted">%</span>
                <IconBtn label="Remove fibre" onClick={() => set('fibres', form.fibres.filter((_, j) => j !== i))} disabled={form.fibres.length === 1}><X className="size-4" /></IconBtn>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between text-sm">
            <Button size="sm" variant="ghost" onClick={() => set('fibres', [...form.fibres, { fibre: '', percentage: Math.max(0, 100 - fibreSum) }])} disabled={form.fibres.length >= 6}><Plus className="size-4" /> Add fibre</Button>
            <span className={cn('font-semibold tabular-nums', Math.abs(fibreSum - 100) > 0.01 ? 'text-madder-700' : 'text-leaf-700')}>Total {fibreSum}%</span>
          </div>
        </Section>

        <Section title="Best for">
          <TagPicker label="Garments & uses" all={USAGE_TAGS} value={form.usageTags ?? []} max={8} onChange={(v) => set('usageTags', v as ProductInput['usageTags'])} />
          <TagPicker label="Occasions" all={OCCASION_TAGS} value={form.occasionTags ?? []} max={6} onChange={(v) => set('occasionTags', v as ProductInput['occasionTags'])} />
        </Section>

        <Section title="Selling">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Sold per" value={form.priceUnit} onChange={(e) => set('priceUnit', e.target.value as ProductInput['priceUnit'])} disabled={Boolean(product && status !== 'DRAFT')} hint={product && status !== 'DRAFT' ? 'Fixed once a listing has been submitted.' : undefined}>
              {PRICE_UNITS.map((u) => <option key={u} value={u}>{titleCase(u)}</option>)}
            </SelectField>
            <div className="space-y-2 pt-7 text-sm" data-error={errors.retail ? true : undefined}>
              <label className="flex items-center gap-2"><input type="checkbox" checked={form.retail} onChange={(e) => set('retail', e.target.checked)} className="size-4 accent-neel-800" /> Retail buyers</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={form.wholesale} onChange={(e) => set('wholesale', e.target.checked)} className="size-4 accent-neel-800" /> Wholesale (tier prices)</label>
              {errors.retail && <p role="alert" className="text-madder-700">{errors.retail}</p>}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextArea label="Care instructions" value={form.careInstructions ?? ''} onChange={(v) => set('careInstructions', v)} rows={3} max={1000} optional />
            <TextArea label="Shipping notes" value={form.shippingInfo ?? ''} onChange={(v) => set('shippingInfo', v)} rows={3} max={1000} optional hint="e.g. Dispatched in 2 days, rolled on a tube." />
          </div>
        </Section>

        <Section title="Colours & prices" error={errors.variants}>
          <div className="space-y-4">
            {form.variants.map((v, i) => (
              <VariantCard key={(v as { id?: string }).id ?? i} i={i} v={v} unit={form.priceUnit} errors={errors} stock={(v as { id?: string }).id ? product?.stock[(v as { id: string }).id] : undefined}
                onChange={(p) => setVariant(i, p)} onRemove={() => set('variants', form.variants.filter((_, j) => j !== i))} />
            ))}
          </div>
          <Button variant="secondary" size="sm" onClick={() => set('variants', [...form.variants, newVariant()])} disabled={form.variants.length >= 20}><Plus className="size-4" /> Add colour</Button>
        </Section>
      </fieldset>

      {product ? <PhotosSection product={product} locked={locked} /> : <Card className="p-6 text-sm text-muted"><ImagePlus className="mb-2 size-5" />Save the draft first, then add up to 8 photos.</Card>}

      {/* Sticky action bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-6">
          {formError && <p role="alert" className="mr-auto text-sm font-semibold text-madder-700">{formError}</p>}
          {product && status !== 'ARCHIVED' && <Button variant="danger" size="sm" loading={busy === 'archive'} onClick={() => confirm('Archive this listing? It will be hidden from buyers.') && action('archive')} icon={<Archive className="size-4" />}>Archive</Button>}
          {!locked && <Button variant={canSubmit ? 'secondary' : 'primary'} loading={busy === 'save'} onClick={save}>{product ? 'Save changes' : 'Save draft'}</Button>}
          {canSubmit && !locked && <Button loading={busy === 'submit'} disabled={me?.status !== 'APPROVED' || product.images.length === 0} onClick={() => action('submit')} icon={<Send className="size-4" />} title={product.images.length === 0 ? 'Add a photo first' : undefined}>Submit for review</Button>}
        </div>
      </div>
    </div>
  );
}

function VariantCard({ i, v, unit, errors, stock, onChange, onRemove }: { i: number; v: VariantInput; unit: ProductInput['priceUnit']; errors: Errors; stock?: { sku: string; onHand: number; reserved: number }; onChange: (p: Partial<VariantInput>) => void; onRemove: () => void }) {
  const e = (k: string) => errors[`variants.${i}.${k}`];
  const isExisting = Boolean((v as { id?: string }).id);
  const u = UNIT_LABEL[unit ?? 'METRE'];
  const num = (val: string) => (val === '' ? undefined : Number(val));
  const tiers = v.tiers ?? [];
  return (
    <div className={cn('rounded-xl border p-4', v.isActive === false ? 'border-dashed border-line bg-cream/50' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-3">
        <input type="color" value={v.colourHex} onChange={(ev) => onChange({ colourHex: ev.target.value })} aria-label="Colour swatch" className="h-10 w-12 cursor-pointer rounded border border-line" />
        <div className="min-w-40 flex-1"><TextField label="Colour name" value={v.colourName} onChange={(ev) => onChange({ colourName: ev.target.value })} error={e('colourName')} maxLength={60} /></div>
        <div className="w-28"><TextField label="Size (optional)" value={v.sizeLabel ?? ''} onChange={(ev) => onChange({ sizeLabel: ev.target.value || undefined })} error={e('sizeLabel')} maxLength={20} placeholder="M, 38…" /></div>
        <div className="w-40">
          <SelectField label="Colour family" value={v.colourFamily} onChange={(ev) => onChange({ colourFamily: ev.target.value as VariantInput['colourFamily'] })}>
            {COLOUR_FAMILIES.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
          </SelectField>
        </div>
        <span className="mt-6 size-5 rounded-full border border-line" style={{ background: COLOUR_FAMILY_HEX[v.colourFamily] }} aria-hidden="true" />
        <div className="mt-6 ml-auto flex items-center gap-2">
          {isExisting ? (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.isActive !== false} onChange={(ev) => onChange({ isActive: ev.target.checked })} className="size-4 accent-neel-800" /> Active</label>
          ) : (
            <IconBtn label="Remove colour" onClick={onRemove}><Trash2 className="size-4" /></IconBtn>
          )}
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <TextField label={`Price /${u} (incl. GST)`} type="number" step="0.01" value={v.basePrice ?? ''} onChange={(ev) => onChange({ basePrice: num(ev.target.value) as number })} error={e('basePrice')} />
        <TextField label="MRP" type="number" step="0.01" value={v.mrp ?? ''} onChange={(ev) => onChange({ mrp: num(ev.target.value) })} error={e('mrp')} optional />
        <TextField label={`Minimum order (${u})`} type="number" step="0.5" value={v.moq ?? 1} onChange={(ev) => onChange({ moq: num(ev.target.value) })} error={e('moq')} />
        <TextField label={`Step (${u})`} type="number" step="0.25" value={v.qtyStep ?? 0.5} onChange={(ev) => onChange({ qtyStep: num(ev.target.value) })} error={e('qtyStep')} />
        {unit === 'METRE' ? (
          <TextField label='Width (inches)' type="number" value={v.widthInches ?? ''} onChange={(ev) => onChange({ widthInches: num(ev.target.value) })} error={e('widthInches')} optional />
        ) : (
          <TextField label="Pack / size label" value={v.packLabel ?? ''} onChange={(ev) => onChange({ packLabel: ev.target.value })} optional placeholder="e.g. 2.5 m set" />
        )}
        <TextField label="Swatch price" type="number" step="1" value={v.swatchPrice ?? ''} onChange={(ev) => onChange({ swatchPrice: num(ev.target.value) })} error={e('swatchPrice')} optional hint="Offer a small sample." />
        <TextField label="Low-stock alert at" type="number" value={v.lowStockThreshold ?? 10} onChange={(ev) => onChange({ lowStockThreshold: num(ev.target.value) })} />
        {isExisting ? (
          <div className="text-sm"><p className="font-semibold">Stock</p><p className="mt-2.5 tabular-nums text-muted">{stock ? `${stock.onHand} ${u} on hand · ${stock.reserved} reserved` : '—'}</p></div>
        ) : (
          <TextField label={`Opening stock (${u})`} type="number" value={v.initialStock ?? 0} onChange={(ev) => onChange({ initialStock: num(ev.target.value) })} error={e('initialStock')} />
        )}
      </div>
      <details className="mt-3" open={tiers.length > 0}>
        <summary className="cursor-pointer text-sm font-semibold text-neel-800">Bulk price tiers ({tiers.length})</summary>
        <div className="mt-2 space-y-2">
          {tiers.map((t, k) => (
            <div key={k} className="flex flex-wrap items-center gap-2 text-sm">
              <span>From</span>
              <input aria-label="Tier minimum quantity" type="number" value={t.minQuantity} onChange={(ev) => onChange({ tiers: tiers.map((x, j) => (j === k ? { ...x, minQuantity: Number(ev.target.value) } : x)) })} className="h-9 w-24 rounded-lg border border-line px-2 tabular-nums" />
              <span>{u} →</span>
              <input aria-label="Tier unit price" type="number" step="0.01" value={t.unitPrice} onChange={(ev) => onChange({ tiers: tiers.map((x, j) => (j === k ? { ...x, unitPrice: Number(ev.target.value) } : x)) })} className="h-9 w-28 rounded-lg border border-line px-2 tabular-nums" />
              <span>/{u}</span>
              <IconBtn label="Remove tier" onClick={() => onChange({ tiers: tiers.filter((_, j) => j !== k) })}><X className="size-4" /></IconBtn>
              {(e(`tiers.${k}.minQuantity`) || e(`tiers.${k}.unitPrice`)) && <span role="alert" className="text-madder-700">{e(`tiers.${k}.minQuantity`) ?? e(`tiers.${k}.unitPrice`)}</span>}
            </div>
          ))}
          <Button size="sm" variant="ghost" disabled={tiers.length >= 6} onClick={() => {
            const last = tiers.at(-1);
            onChange({ tiers: [...tiers, { minQuantity: last ? Number(last.minQuantity) * 2 : 25, unitPrice: Math.round(Number(last?.unitPrice ?? v.basePrice ?? 100) * 0.92) }] });
          }}><Plus className="size-4" /> Add tier</Button>
        </div>
      </details>
    </div>
  );
}

function PhotosSection({ product, locked }: { product: EditableProduct; locked: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const variants = product.input.variants;
  const update = (p: EditableProduct) => qc.setQueryData(['seller', 'product', product.id], p);
  const files = async (list: FileList | null) => {
    if (!list) return;
    const room = 8 - product.images.length;
    const picked = [...list].slice(0, room);
    if (list.length > room) toast.info(`Only ${room} more photo${room === 1 ? '' : 's'} fit (8 maximum).`);
    for (const f of picked) {
      if (f.size > 5 * 1024 * 1024) { toast.error(`${f.name} is over 5 MB.`); continue; }
      const fd = new FormData();
      fd.append('file', f);
      setUploading((n) => n + 1);
      try {
        update((await apiUpload<{ product: EditableProduct }>(`/seller/products/${product.id}/images`, fd)).product);
      } catch (err) {
        toast.error(`${f.name}: ${(err as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (input.current) input.current.value = '';
    void qc.invalidateQueries({ queryKey: ['seller', 'products'] });
  };
  const patch = async (imageId: string, body: object) => {
    try { update((await api<{ product: EditableProduct }>(`/seller/products/${product.id}/images/${imageId}`, { method: 'PATCH', body })).product); } catch (err) { toast.error((err as Error).message); }
  };
  const remove = async (imageId: string) => {
    try { update((await api<{ product: EditableProduct }>(`/seller/products/${product.id}/images/${imageId}`, { method: 'DELETE' })).product); } catch (err) { toast.error((err as Error).message); }
  };
  return (
    <Section title={`Photos (${product.images.length}/8)`} id="photos">
      <p className="-mt-2 text-sm text-muted">JPG, PNG or WebP, at least 300 px on each side, up to 5 MB. Location and camera data are removed automatically. Link a photo to a colour so buyers see it when they pick that colour.</p>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {product.images.map((img) => (
          <li key={img.id} className="overflow-hidden rounded-xl border border-line bg-white">
            <div className="relative aspect-square bg-cream-200">
              <img src={img.url} alt={img.alt ?? ''} className="size-full object-cover" />
              {img.isPrimary && <span className="absolute top-2 left-2 rounded-full bg-neel-800 px-2 py-0.5 text-xs font-bold text-cream">Cover</span>}
            </div>
            {!locked && (
              <div className="space-y-2 p-2">
                <select aria-label="Linked colour" value={img.variantId ?? ''} onChange={(e) => patch(img.id, { variantId: e.target.value || null })} className="h-8 w-full rounded-md border border-line px-2 text-xs">
                  <option value="">All colours</option>
                  {variants.map((v) => <option key={v.id} value={v.id}>{v.colourName}</option>)}
                </select>
                <div className="flex justify-between">
                  <button disabled={img.isPrimary} onClick={() => patch(img.id, { isPrimary: true })} className="flex items-center gap-1 text-xs font-semibold text-neel-800 disabled:text-muted"><Star className="size-3.5" /> {img.isPrimary ? 'Cover photo' : 'Make cover'}</button>
                  <IconBtn label="Delete photo" onClick={() => remove(img.id)}><Trash2 className="size-4" /></IconBtn>
                </div>
              </div>
            )}
          </li>
        ))}
        {!locked && product.images.length < 8 && (
          <li>
            <button onClick={() => input.current?.click()} disabled={uploading > 0} className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line text-sm font-semibold text-neel-800 hover:border-neel-200 hover:bg-neel-50">
              <ImagePlus className="size-6" /> {uploading ? `Uploading ${uploading}…` : 'Add photos'}
            </button>
            <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" onChange={(e) => files(e.target.files)} />
          </li>
        )}
      </ul>
    </Section>
  );
}

// ---------------------------------------------------------------- small pieces

function Section({ title, children, error, id }: { title: string; children: ReactNode; error?: string; id?: string }) {
  return (
    <Card className="space-y-4 p-5 sm:p-6">
      <h2 id={id} className="scroll-mt-24 font-sans text-base font-bold">{title}</h2>
      {error && <p role="alert" data-error className="text-sm font-semibold text-madder-700">{error}</p>}
      {children}
    </Card>
  );
}

function TextArea({ label, value, onChange, error, rows, max, hint, optional }: { label: string; value: string; onChange: (v: string) => void; error?: string; rows: number; max: number; hint?: string; optional?: boolean }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="flex justify-between font-semibold">{label}<span className="text-xs font-normal text-muted">{optional ? 'Optional · ' : ''}{value.length}/{max}</span></span>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} maxLength={max} aria-invalid={Boolean(error)} className={cn('block w-full rounded-lg border px-3.5 py-2.5 text-[15px] focus:ring-3 focus:ring-neel-100 focus:outline-none', error ? 'border-madder-500' : 'border-line focus:border-neel-400')} />
      {error ? <span role="alert" className="block text-madder-700">{error}</span> : hint && <span className="block text-muted">{hint}</span>}
    </label>
  );
}

function TagPicker({ label, all, value, onChange, max }: { label: string; all: readonly string[]; value: string[]; onChange: (v: string[]) => void; max: number }) {
  const set = useMemo(() => new Set(value), [value]);
  return (
    <div>
      <p className="text-sm font-semibold">{label} <span className="font-normal text-muted">· up to {max}</span></p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {all.map((t) => {
          const on = set.has(t);
          return (
            <button key={t} type="button" aria-pressed={on} disabled={!on && value.length >= max} onClick={() => onChange(on ? value.filter((x) => x !== t) : [...value, t])}
              className={cn('rounded-full border px-2.5 py-1 text-xs font-semibold disabled:opacity-40', on ? 'border-neel-800 bg-neel-800 text-cream' : 'border-line bg-white hover:border-neel-200')}>
              {titleCase(t)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function IconBtn({ label, onClick, children, disabled }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label} className="rounded p-1.5 text-muted hover:bg-cream-200 hover:text-madder-700 disabled:opacity-30">{children}</button>;
}
