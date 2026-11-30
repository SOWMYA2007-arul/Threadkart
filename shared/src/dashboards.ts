/** Seller & admin contracts. */
import { z } from 'zod';
import { COLOUR_FAMILIES, MATERIALS, OCCASION_TAGS, PATTERNS, USAGE_TAGS, WEAVE_TYPES } from './catalogue.js';

export { OCCASION_TAGS, USAGE_TAGS, WEAVE_TYPES };

export const PRICE_UNITS = ['METRE', 'PIECE', 'SET', 'KG', 'ROLL'] as const;
export const DOCUMENT_TYPES = ['GST_CERTIFICATE', 'UDYAM', 'PAN', 'BANK_PROOF', 'TRADE_LICENCE', 'OTHER'] as const;

const money = z.coerce.number().positive('Must be more than 0').max(1_000_000);
const qty = z.coerce.number().positive().max(100_000);
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const optNum = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), s.optional());

export const priceTierInput = z.object({ minQuantity: qty, unitPrice: money });

export const variantInputSchema = z
  .object({
    id: z.uuid().optional(), // present when editing an existing variant
    colourName: z.string().trim().min(1, 'Name the colour').max(60),
    colourHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Pick a colour'),
    colourFamily: z.enum(COLOUR_FAMILIES, { error: 'Choose a colour family' }),
    designName: optText(100),
    sizeLabel: optText(20),
    widthInches: optNum(z.coerce.number().min(10, 'At least 10"').max(200)),
    packLabel: optText(60),
    basePrice: money,
    mrp: optNum(money),
    moq: qty.default(1),
    qtyStep: qty.default(0.5),
    swatchPrice: optNum(money),
    lowStockThreshold: z.coerce.number().min(0).max(100_000).default(10),
    /** Only for new variants; later changes go through stock adjustments (audited ledger). */
    initialStock: z.coerce.number().min(0).max(1_000_000).default(0),
    isActive: z.boolean().default(true),
    tiers: z.array(priceTierInput).max(6).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.mrp !== undefined && v.mrp < v.basePrice) ctx.addIssue({ code: 'custom', path: ['mrp'], message: 'MRP can’t be below the price' });
    const ratio = v.moq / v.qtyStep;
    if (Math.abs(ratio - Math.round(ratio)) > 1e-6) ctx.addIssue({ code: 'custom', path: ['moq'], message: 'Minimum order must be a multiple of the step' });
    const tiers = [...v.tiers].sort((a, b) => a.minQuantity - b.minQuantity);
    tiers.forEach((t, i) => {
      if (t.minQuantity <= v.moq) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'minQuantity'], message: 'Tier quantity must exceed the minimum order' });
      const prev = i === 0 ? v.basePrice : tiers[i - 1]!.unitPrice;
      if (t.unitPrice >= prev) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'unitPrice'], message: 'Each tier must be cheaper than the one before' });
      if (i > 0 && t.minQuantity === tiers[i - 1]!.minQuantity) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'minQuantity'], message: 'Duplicate tier quantity' });
    });
  });
export type VariantInput = z.input<typeof variantInputSchema>;

export const productInputSchema = z
  .object({
    name: z.string().trim().min(5, 'Use at least 5 characters').max(200),
    categorySlug: z.string().trim().min(1, 'Choose a category'),
    description: z.string().trim().min(40, 'Describe the fabric in at least 40 characters').max(5000),
    material: z.enum(MATERIALS, { error: 'Choose the main material' }),
    pattern: z.enum(PATTERNS, { error: 'Choose a pattern' }),
    weaveType: z.enum(WEAVE_TYPES).optional(),
    texture: optText(60),
    gsm: optNum(z.coerce.number().int().min(10).max(1500)),
    usageTags: z.array(z.enum(USAGE_TAGS)).max(8).default([]),
    occasionTags: z.array(z.enum(OCCASION_TAGS)).max(6).default([]),
    priceUnit: z.enum(PRICE_UNITS).default('METRE'),
    retail: z.boolean().default(true),
    wholesale: z.boolean().default(false),
    careInstructions: optText(1000),
    shippingInfo: optText(1000),
    fibres: z.array(z.object({ fibre: z.string().trim().min(2).max(40), percentage: z.coerce.number().positive().max(100) })).min(1, 'Add the fibre composition').max(6),
    variants: z.array(variantInputSchema).min(1, 'Add at least one colour / variant').max(20),
  })
  .superRefine((p, ctx) => {
    const sum = p.fibres.reduce((s, f) => s + f.percentage, 0);
    if (Math.abs(sum - 100) > 0.01) ctx.addIssue({ code: 'custom', path: ['fibres'], message: `Composition must add up to 100% (now ${sum}%)` });
    if (new Set(p.fibres.map((f) => f.fibre.toLowerCase())).size !== p.fibres.length) ctx.addIssue({ code: 'custom', path: ['fibres'], message: 'Each fibre once' });
    if (!p.retail && !p.wholesale) ctx.addIssue({ code: 'custom', path: ['retail'], message: 'Sell retail, wholesale, or both' });
    if (!p.variants.some((v) => v.isActive !== false)) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Keep at least one variant active' });
  });
export type ProductInput = z.input<typeof productInputSchema>;
export type ProductInputParsed = z.output<typeof productInputSchema>;

export const stockAdjustSchema = z.object({
  change: z.coerce.number().refine((n) => n !== 0, 'Enter a non-zero change').refine((n) => Math.abs(n) <= 1_000_000),
  reason: z.enum(['RESTOCK', 'ADJUSTMENT']),
  note: z.string().trim().min(3, 'Add a short note').max(200),
  lowStockThreshold: optNum(z.coerce.number().min(0).max(100_000)),
});

export const sellerOrderUpdateSchema = z
  .object({
    status: z.enum(['PROCESSING', 'SHIPPED', 'DELIVERED']),
    carrier: optText(60),
    trackingNumber: optText(80),
    trackingUrl: z.preprocess((v) => (v === '' ? undefined : v), z.url({ protocol: /^https?$/, error: 'Enter a valid http(s) link' }).max(500).optional()),
    estimatedDelivery: z.preprocess((v) => (v === '' ? undefined : v), z.iso.date().optional()),
    note: optText(300),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'SHIPPED' && (!v.carrier || !v.trackingNumber)) ctx.addIssue({ code: 'custom', path: ['trackingNumber'], message: 'Carrier and tracking number are required to mark as shipped' });
  });

export const returnDecisionSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT', 'RECEIVE']), note: optText(500) })
  .superRefine((v, ctx) => {
    if (v.decision === 'REJECT' && !v.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Tell the customer why' });
  });

export const sellerProfileSchema = z.object({
  description: optText(1000),
  displayLocation: optText(80),
  gstin: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN').optional()),
});

// ---------------------------------------------------------------- admin

const reasonFor = <T extends string>(needs: T[]) => (v: { decision: string; reason?: string }, ctx: z.RefinementCtx) => {
  if (needs.includes(v.decision as T) && !v.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is required' });
};

export const sellerDecisionSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT', 'SUSPEND', 'REINSTATE']), reason: optText(500) })
  .superRefine(reasonFor(['REJECT', 'SUSPEND']));

export const userActionSchema = z
  .object({ decision: z.enum(['SUSPEND', 'REACTIVATE']), reason: optText(500) })
  .superRefine(reasonFor(['SUSPEND']));

export const productDecisionSchema = z
  .object({ decision: z.enum(['APPROVE', 'REJECT', 'TAKEDOWN']), reason: optText(500) })
  .superRefine(reasonFor(['REJECT', 'TAKEDOWN']));

export const reviewDecisionSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']) });

export const categoryInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,100}$/, 'Lower-case letters, numbers and hyphens').optional(),
  parentSlug: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  description: optText(500),
  taxRate: z.coerce.number().min(0).max(28).default(5),
  sortOrder: z.coerce.number().int().min(0).max(1000).default(0),
  isActive: z.boolean().default(true),
});

export const disputeCreateSchema = z.object({
  sellerOrderId: z.uuid().optional(),
  subject: z.string().trim().min(5, 'Add a short subject').max(160),
  description: z.string().trim().min(20, 'Describe the problem (at least 20 characters)').max(3000),
});

export const disputeUpdateSchema = z
  .object({ status: z.enum(['IN_REVIEW', 'RESOLVED', 'CLOSED']), resolution: optText(2000) })
  .superRefine((v, ctx) => {
    if ((v.status === 'RESOLVED' || v.status === 'CLOSED') && !v.resolution) ctx.addIssue({ code: 'custom', path: ['resolution'], message: 'Record the resolution' });
  });

// ---------------------------------------------------------------- response shapes

export interface SellerAnalytics {
  range: { from: string; to: string };
  totals: { revenue: number; orders: number; units: number; averageOrderValue: number; cancelled: number; refunds: number };
  daily: { date: string; revenue: number; orders: number }[];
  topProducts: { productId: string; name: string; revenue: number; quantity: number }[];
  byStatus: Record<string, number>;
  lowStock: number;
  pendingActions: { toPrepare: number; toShip: number; returns: number };
}
