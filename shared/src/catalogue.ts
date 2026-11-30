/** Catalogue query contract and response shapes (shared by API and storefront). */
import { z } from 'zod';

export const MATERIALS = ['COTTON', 'SILK', 'LINEN', 'POLYESTER', 'VISCOSE', 'WOOL'] as const;
export const PATTERNS = ['SOLID', 'FLORAL', 'ETHNIC', 'PAISLEY', 'GEOMETRIC', 'ABSTRACT', 'STRIPES', 'CHECKS', 'POLKA', 'EMBROIDERED'] as const;
export const COLOUR_FAMILIES = ['RED', 'PINK', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE', 'PURPLE', 'BROWN', 'BEIGE', 'WHITE', 'GREY', 'BLACK', 'GOLD', 'MULTI'] as const;
export const WEAVE_TYPES = ['PLAIN', 'TWILL', 'SATIN', 'JACQUARD', 'DOBBY', 'CREPE', 'KNIT', 'NON_WOVEN', 'OTHER'] as const;
export const USAGE_TAGS = ['KURTA', 'DRESS', 'SHIRT', 'TROUSER', 'SAREE', 'SAREE_BLOUSE', 'BLOUSE', 'LEHENGA', 'DUPATTA', 'SALWAR_SUIT', 'TOP', 'PALAZZO', 'JACKET', 'BLAZER', 'SUIT', 'KIDSWEAR', 'LINING', 'UNIFORM', 'SCARF', 'CURTAIN', 'SOFA', 'CHAIR', 'CUSHION', 'BEDSHEET', 'DUVET_COVER', 'PILLOW_COVER'] as const;
export const OCCASION_TAGS = ['CASUAL', 'FORMAL', 'FESTIVE', 'BRIDAL', 'PARTY', 'HOME'] as const;
export const SORTS = ['relevance', 'popular', 'newest', 'price_asc', 'price_desc'] as const;
export type SortKey = (typeof SORTS)[number];
export type PriceUnit = 'METRE' | 'PIECE' | 'SET' | 'KG' | 'ROLL';

/** Swatch colours for colour-family filter chips. */
export const COLOUR_FAMILY_HEX: Record<(typeof COLOUR_FAMILIES)[number], string> = {
  RED: '#B0182B', PINK: '#D1246E', ORANGE: '#F08A24', YELLOW: '#E0A526', GREEN: '#2F7A4B', BLUE: '#2E3A87',
  PURPLE: '#5E2E86', BROWN: '#6F4E37', BEIGE: '#D8C7A6', WHITE: '#FAFAF7', GREY: '#A3A6A8', BLACK: '#151515',
  GOLD: '#B8913B', MULTI: 'conic-gradient(#B0182B,#E0A526,#2F7A4B,#2E3A87,#B0182B)',
};

/** Accepts `a,b` or repeated params, normalises to an upper-case list from an allow-list. */
const listOf = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      const items = (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim().toUpperCase()).filter(Boolean);
      return items.length ? items : undefined;
    })
    .pipe(z.array(z.enum(values)).max(values.length).optional());

const slugList = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    const items = (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9-]{1,180}$/.test(s));
    return items.length ? items.slice(0, 20) : undefined;
  });

const num = (min: number, max: number) => z.coerce.number().min(min).max(max).optional();
const boolish = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1'));

export const productQuerySchema = z.object({
  q: z.string().trim().max(200).optional().transform((v) => (v ? v : undefined)),
  category: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{1,100}$/).optional(),
  material: listOf(MATERIALS),
  pattern: listOf(PATTERNS),
  colour: listOf(COLOUR_FAMILIES),
  /** Garment / home use (matches any). */
  usage: listOf(USAGE_TAGS),
  occasion: listOf(OCCASION_TAGS),
  seller: slugList,
  priceMin: num(0, 1_000_000),
  priceMax: num(0, 1_000_000),
  widthMin: num(0, 200),
  widthMax: num(0, 200),
  gsmMin: num(0, 1500),
  gsmMax: num(0, 1500),
  moqMax: num(0, 100_000),
  inStock: boolish,
  /** Option 2D: true = don't turn a colour named in the search words into a filter ("show all colours"). */
  anyColour: boolish,
  channel: z.enum(['retail', 'wholesale']).optional(),
  sort: z.enum(SORTS).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(48).default(24),
});
export type ProductQuery = z.infer<typeof productQuerySchema>;
export type ProductQueryInput = z.input<typeof productQuerySchema>;

export interface ColourSwatch {
  name: string | null;
  hex: string | null;
}

export interface ProductCard {
  id: string;
  slug: string;
  name: string;
  material: string;
  pattern: string;
  gsm: number | null;
  priceUnit: PriceUnit;
  priceMin: number;
  priceMax: number;
  mrpMax: number | null;
  moqMin: number;
  available: number;
  lowStock: boolean;
  hasTiers: boolean;
  retail: boolean;
  wholesale: boolean;
  colours: ColourSwatch[];
  image: { url: string; alt: string | null } | null;
  rating: number;
  reviewCount: number;
  publishedAt: string;
  category: { slug: string; name: string };
  seller: { slug: string; name: string; location: string | null };
}

export interface FacetCount {
  value: string;
  label: string;
  count: number;
}

export interface ProductFacets {
  materials: FacetCount[];
  patterns: FacetCount[];
  colours: FacetCount[];
  sellers: FacetCount[];
  price: { min: number; max: number } | null;
  gsm: { min: number; max: number } | null;
  widths: number[];
}

export interface ProductListResponse {
  items: ProductCard[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  facets: ProductFacets;
  /**
   * How the search text matched: 'exact' = every word, 'fuzzy' = close spelling,
   * 'any' = at least one word. The UI tells shoppers when results are not exact.
   */
  matchMode: 'exact' | 'fuzzy' | 'any';
  /** How many results were found only by matching the text against product images (Option 2A); 0 = keyword results only. */
  visualMatches?: number;
  /** Option 2D: the search words named a colour, so only products in it are shown (relaxed: none was, so all are). */
  colourFilter?: { colours: string[]; relaxed: boolean } | null;
  /** Present for keyword searches; send back with clicks for conversion analytics. */
  searchEventId: number | null;
  category: { slug: string; name: string; description: string | null; breadcrumb: { slug: string; name: string }[] } | null;
}

export interface PriceTier {
  minQuantity: number;
  unitPrice: number;
}

export interface ProductVariantDetail {
  id: string;
  sku: string;
  colourName: string | null;
  colourHex: string | null;
  colourFamily: string | null;
  designName: string | null;
  /** Garment size ("M", "38", "Free size"); null for fabric and unsized items. */
  sizeLabel: string | null;
  widthInches: number | null;
  packLabel: string | null;
  price: number;
  mrp: number | null;
  moq: number;
  qtyStep: number;
  available: number;
  lowStock: boolean;
  isDefault: boolean;
  /** Price of a small sample cut; null when the seller doesn't offer swatches. */
  swatchPrice: number | null;
  tiers: PriceTier[];
}

export interface ProductDetail {
  id: string;
  slug: string;
  name: string;
  description: string;
  material: string;
  pattern: string;
  weaveType: string | null;
  texture: string | null;
  gsm: number | null;
  usageTags: string[];
  occasionTags: string[];
  priceUnit: PriceUnit;
  retail: boolean;
  wholesale: boolean;
  careInstructions: string | null;
  shippingInfo: string | null;
  rating: number;
  reviewCount: number;
  publishedAt: string;
  fibres: { fibre: string; percentage: number }[];
  variants: ProductVariantDetail[];
  images: { url: string; alt: string | null; variantId: string | null }[];
  category: { slug: string; name: string; breadcrumb: { slug: string; name: string }[] };
  seller: { slug: string; name: string; type: string; location: string | null; description: string | null; since: string };
}

export interface CategoryNode {
  slug: string;
  name: string;
  description: string | null;
  productCount: number;
  children: CategoryNode[];
}

export interface CollectionSummary {
  slug: string;
  name: string;
  kind: 'NEW_ARRIVALS' | 'TRENDING' | 'SEASONAL' | 'FESTIVAL' | 'CURATED' | 'CATEGORY_SPOTLIGHT';
  description: string | null;
  endsAt: string | null;
  products: ProductCard[];
}

export interface DiscoverResponse {
  newArrivals: ProductCard[];
  trending: ProductCard[];
  /** False when trending is backed only by synthetic seed events (development). */
  trendingIsReal: boolean;
  collections: CollectionSummary[];
  spotlight: { category: { slug: string; name: string; description: string | null }; products: ProductCard[] } | null;
}

export const EVENT_SOURCES = ['SEARCH', 'DISCOVER', 'ASSISTANT', 'IMAGE_SEARCH', 'MATCHING', 'CATEGORY', 'DIRECT'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const productEventSchema = z.object({
  productId: z.uuid(),
  variantId: z.uuid().optional(),
  type: z.enum(['VIEW', 'COMPARE_ADD']),
  source: z.enum(EVENT_SOURCES).default('DIRECT'),
  searchEventId: z.coerce.number().int().positive().optional(),
});

/**
 * Where a cart/wishlist add came from, so Demand Intelligence can measure search -> cart -> purchase.
 * The server only accepts a searchEventId made by the same signed-in user or the same browser.
 */
export const attributionSchema = z.object({
  source: z.enum(EVENT_SOURCES).optional(),
  searchEventId: z.coerce.number().int().positive().optional(),
});
export type Attribution = z.infer<typeof attributionSchema>;
export type ProductEventInput = z.infer<typeof productEventSchema>;

// ---------- display helpers shared by UI and tests ----------

export const UNIT_LABEL: Record<PriceUnit, string> = { METRE: 'm', PIECE: 'piece', SET: 'set', KG: 'kg', ROLL: 'roll' };

export const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/[_\s]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/** GSM weight bands used by the Fabric Passport. */
export function gsmBand(gsm: number | null): { label: string; position: number } | null {
  if (gsm === null || gsm === undefined) return null;
  const bands: [number, string][] = [
    [60, 'Sheer'],
    [110, 'Light'],
    [180, 'Light–medium'],
    [260, 'Medium'],
    [360, 'Heavy'],
    [Infinity, 'Very heavy'],
  ];
  const label = bands.find(([max]) => gsm < max)![1];
  const position = Math.max(0, Math.min(1, (gsm - 30) / (450 - 30)));
  return { label, position };
}

/** Unit price for a quantity, applying the best qualifying wholesale tier. */
export function unitPriceFor(basePrice: number, tiers: PriceTier[], quantity: number): number {
  let price = basePrice;
  for (const t of [...tiers].sort((a, b) => a.minQuantity - b.minQuantity)) {
    if (quantity >= t.minQuantity) price = t.unitPrice;
  }
  return price;
}

// ---------------------------------------------------------------- image search (Phase 5)

export interface DetectedColour {
  hex: string;
  share: number;
  family: (typeof COLOUR_FAMILIES)[number];
}

export interface ImageSearchResult {
  product: ProductCard;
  /** Cosine similarity from the active model (only comparable within one response). */
  score: number;
  /** URL of the catalogue photo that matched best. */
  matchedImage: string | null;
  /** Option 2C: up to two short, true reasons from re-ranking ("Blue", "Stripes", "Similar colours"). */
  reasons?: string[];
}

/** Option 2B: how the words typed next to a photo were understood. */
export interface ImageSearchText {
  /** False when the words could not move the photo's vector (no CLIP text side); colour requirements still apply. */
  applied: boolean;
  colours: string[];
  patterns: string[];
  excludeColours: string[];
  excludePatterns: string[];
  /** True when nothing similar had the typed colour, so the closest looks are shown regardless. */
  colourRelaxed: boolean;
}

export interface ImageSearchResponse {
  results: ImageSearchResult[];
  queryColours: DetectedColour[];
  model: string;
  /** True when the primary (CLIP) model is unavailable and the basic colour/texture matcher is used. */
  degraded: boolean;
  lowConfidence: boolean;
  tookMs: number;
  /** Pass back as linkState.searchEventId so product views can be attributed to this search (same visitor only). */
  searchEventId: number;
  /** Set when photo matching had nothing yet and these are simply popular products in the photo's colours. */
  fallback: { reason: 'INDEXING' | 'NO_MATCH'; colours: string[] } | null;
  /** Catalogue photos photo search can match against so far. */
  index: { indexed: number; total: number };
  /** Option 2B: null when no words were added to the photo. */
  text?: ImageSearchText | null;
}

// ---------------------------------------------------------------- product matching (Phase 7)

export interface MatchReason {
  code: string;
  text: string;
}

export interface MatchItem {
  product: ProductCard;
  /** Up to 3 reasons, strongest first, generated from the score components ("why this matches"). */
  reasons: MatchReason[];
  /** For "pairs well with": how to use it ("as a dupatta") and the colour we suggest. */
  role: string | null;
  colour: string | null;
}

export interface ProductMatches {
  available: boolean;
  similar: MatchItem[];
  complements: MatchItem[];
  /** Colour of the anchor the complements were matched to. */
  anchorColour: string | null;
}

export const matchLabelSchema = z.object({
  sourceProductId: z.uuid(),
  candidateProductId: z.uuid(),
  label: z.enum(['GOOD', 'POOR']),
  role: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(300).optional(),
});

/**
 * The colour a product page opens on before the shopper chooses: the shopper's choice if any,
 * otherwise the first colour that can be ordered at its minimum, otherwise the first colour.
 */
export function initialVariant<V extends { id: string; available: number; moq: number }>(variants: V[], chosenId: string | null): V | undefined {
  return variants.find((v) => v.id === chosenId) ?? variants.find((v) => v.available >= v.moq) ?? variants[0];
}

/** Garment sizes in shop order; unknown labels sort after these, alphabetically. */
export const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '28', '30', '32', '34', '36', '38', '40', '42', '44', '46', 'Free size'];

export function sortSizes(sizes: string[]): string[] {
  const rank = (s: string) => {
    const i = SIZE_ORDER.indexOf(s);
    return i === -1 ? SIZE_ORDER.length : i;
  };
  return [...sizes].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * Splits a product's variants into the two choices a shopper makes: colour, then size.
 * `colours` has one representative per colour (the first variant of that colour); `sizesFor`
 * lists that colour's size variants in size order (empty when the product isn't sized).
 */
export function variantChoices<V extends { id: string; colourName: string | null; sizeLabel: string | null }>(variants: V[]) {
  const byColour = new Map<string, V[]>();
  for (const v of variants) {
    const key = v.colourName ?? '';
    byColour.set(key, [...(byColour.get(key) ?? []), v]);
  }
  const colours = [...byColour.values()].map((vs) => vs[0]!);
  const sizesFor = (colourName: string | null): V[] => {
    const vs = (byColour.get(colourName ?? '') ?? []).filter((v) => v.sizeLabel);
    const order = sortSizes(vs.map((v) => v.sizeLabel!));
    return [...vs].sort((a, b) => order.indexOf(a.sizeLabel!) - order.indexOf(b.sizeLabel!));
  };
  return { colours, sizesFor, sized: variants.some((v) => v.sizeLabel) };
}
