/** Fabric assistant contracts (Phase 6). */
import { z } from 'zod';
import { COLOUR_FAMILIES, MATERIALS, OCCASION_TAGS, PATTERNS, SORTS, USAGE_TAGS, type ProductCard } from './catalogue.js';

export const assistantFiltersSchema = z.object({
  materials: z.array(z.enum(MATERIALS)).max(6).default([]),
  patterns: z.array(z.enum(PATTERNS)).max(10).default([]),
  colours: z.array(z.enum(COLOUR_FAMILIES)).max(14).default([]),
  usage: z.array(z.enum(USAGE_TAGS)).max(10).default([]),
  occasions: z.array(z.enum(OCCASION_TAGS)).max(6).default([]),
  priceMin: z.number().min(0).max(1_000_000).nullable().default(null),
  priceMax: z.number().min(0).max(1_000_000).nullable().default(null),
  gsmMin: z.number().int().min(0).max(1500).nullable().default(null),
  gsmMax: z.number().int().min(0).max(1500).nullable().default(null),
  quantity: z.number().positive().max(100_000).nullable().default(null),
  wholesale: z.boolean().default(false),
  sort: z.enum(SORTS).nullable().default(null),
  keywords: z.array(z.string().max(40)).max(5).default([]),
});
export type AssistantFilters = z.infer<typeof assistantFiltersSchema>;

export const ASSISTANT_MAX_MESSAGE = 500;

export const assistantChatSchema = z.object({
  message: z.string().trim().min(1, 'Type a question').max(ASSISTANT_MAX_MESSAGE),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(1000) })).max(8).default([]),
  previous: assistantFiltersSchema.nullable().default(null),
  previousPrices: z.array(z.number().min(0)).max(20).default([]),
});
export type AssistantChatRequest = z.input<typeof assistantChatSchema>;

export type AssistantIntent = 'search' | 'knowledge' | 'greeting' | 'off_topic' | 'support';

/** A button under a reply, e.g. "Open TK-2026-002797". In-app paths only. */
export interface AssistantAction {
  label: string;
  to: string;
}

export interface AssistantSource {
  ref: string;
  title: string;
  excerpt: string;
}

export interface AssistantReply {
  intent: AssistantIntent;
  /** Reply text. May contain [P1]… (product refs, see `refs`) and [K1]… (guide refs, see `sources`). */
  text: string;
  /** "ai": written by the LLM and grounding-checked; "basic": rule-based summary (LLM off, over quota or failed checks). */
  mode: 'ai' | 'basic';
  notice: 'llm_unavailable' | 'llm_disabled' | 'grounding' | null;
  /** Ref -> product id for every product the reply may cite. */
  refs: Record<string, string>;
  /** Recommended first, then other matches (max 8). Live data from the database. */
  products: ProductCard[];
  sources: AssistantSource[];
  followUps: string[];
  /** Links for support answers (orders, returns, sign in…). */
  actions: AssistantAction[];
  /** Filters understood (send back as `previous` on the next turn). */
  filters: AssistantFilters;
  /** Human labels of filters that were loosened because nothing matched exactly. */
  relaxed: string[];
  total: number;
  /** /search URL with the same filters, for "see all results". */
  searchUrl: string | null;
  searchEventId: number | null;
}
