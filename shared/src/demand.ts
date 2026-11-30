/** Demand Intelligence (admin): contracts for aggregated, k-anonymous demand analytics. */
import { z } from 'zod';

export const DEMAND_SCOPES = ['REAL', 'ALL'] as const;
export type DemandScope = (typeof DEMAND_SCOPES)[number];
export const DEMAND_WINDOWS = [4, 8, 12] as const;

export const demandQuerySchema = z.object({
  weeks: z.coerce.number().int().refine((n) => (DEMAND_WINDOWS as readonly number[]).includes(n), 'weeks must be 4, 8 or 12').default(4),
  /** REAL = real shopper events only; ALL = also the clearly flagged simulated demo events. */
  scope: z.enum(DEMAND_SCOPES).default('REAL'),
});
export type DemandQuery = z.infer<typeof demandQuerySchema>;

export type TrendStatus = 'rising' | 'new' | 'falling' | 'steady' | 'insufficient';
export type OpportunityKind = 'SOURCE_NEW' | 'RESTOCK' | 'EXPAND_RANGE' | 'IMPROVE_LISTINGS';
export type SearchKind = 'KEYWORD' | 'ASSISTANT' | 'IMAGE';

export interface DemandWindow {
  from: string; // first day (inclusive), YYYY-MM-DD in DEMAND_TIMEZONE
  to: string; // last day (inclusive)
  weeks: number;
  previousFrom: string;
  timezone: string;
}

export interface DemandRun {
  id: number;
  status: 'RUNNING' | 'OK' | 'FAILED';
  startedAt: string;
  finishedAt: string | null;
  method: { grouping?: string; summaries?: string; minUsers?: number };
  stats: Record<string, unknown>;
  error: string | null;
}

/** null = fewer than k distinct people, so the value is withheld. */
export interface FunnelRates {
  searches: number;
  searchers: number;
  zeroResultPct: number;
  unmetPct: number;
  clickPct: number;
  cartPct: number;
  purchasePct: number;
}

export interface DemandOverview {
  k: number;
  scope: DemandScope;
  window: DemandWindow;
  lastRun: DemandRun | null;
  /** Share of searches in the window that are simulated (0 when scope = REAL). */
  simulatedPct: number;
  current: FunnelRates | null;
  previous: FunnelRates | null;
  byType: ({ type: SearchKind } & FunnelRates)[];
}

export interface SupplySnapshot {
  listings: number;
  inStock: number;
  lowStock: number;
  sellers: number;
}

export interface DemandGroupRow {
  id: number;
  label: string;
  /** Most common wording, only if at least k different people typed exactly that. */
  topQuery: string | null;
  searchers: number;
  searches: number;
  zeroResultPct: number;
  unmetPct: number;
  /** Distinct people whose search went unmet; null if fewer than k. */
  unmetSearchers: number | null;
  clickPct: number;
  cartPct: number;
  purchasePct: number;
  /** Previous window of the same length; null if fewer than k. */
  previousSearchers: number | null;
  changePct: number | null;
  trend: TrendStatus;
  trendP: number | null;
  /** Distinct searchers per complete week (oldest first); null where fewer than k. */
  weekly: { week: string; searchers: number | null }[];
  /** Last two complete months. */
  monthly: { month: string; searchers: number | null }[];
  supply: SupplySnapshot | null;
}

export interface DemandGroupsResponse {
  k: number;
  window: DemandWindow;
  groups: DemandGroupRow[];
  /** Groups that had searches in the window but fewer than k distinct searchers (not shown). */
  hiddenGroups: number;
}

export interface AttributeRow {
  value: string;
  searchers: number | null;
  searchSharePct: number | null;
  unmetPct: number | null;
  buyers: number | null;
  purchaseSharePct: number | null;
}

export interface DemandAttributesResponse {
  k: number;
  window: DemandWindow;
  materials: AttributeRow[];
  patterns: AttributeRow[];
  colours: AttributeRow[];
  categories: { category: string; buyers: number; purchases: number; afterSearchPct: number }[];
}

export interface DemandOpportunity {
  id: number;
  groupId: number;
  label: string;
  kind: OpportunityKind;
  score: number;
  summary: string;
  summarySource: 'TEMPLATE' | 'LLM';
  evidence: {
    weeks: number;
    searchers: number;
    searches: number;
    unmetSharePct: number;
    zeroSharePct: number;
    previousSearchers: number;
    trend: TrendStatus;
    changePct: number | null;
    trendP: number | null;
    listings: number;
    inStock: number;
    lowStock: number;
    sellers: number;
    clickRatePct: number;
    cartPerClickPct: number;
    marketCartPerClickPct: number;
    purchasedSearches: number;
    topColours: string[];
    topUses: string[];
  };
  createdAt: string;
}

export interface DemandOpportunitiesResponse {
  k: number;
  scope: DemandScope;
  run: DemandRun | null;
  opportunities: DemandOpportunity[];
}

export interface DemandGroupDetail {
  k: number;
  window: DemandWindow;
  group: DemandGroupRow;
  attributes: { names: string[]; materials: string[]; patterns: string[]; properties: string[]; residual: string[]; usage: string[]; colours: string[] };
  /** Wordings typed by at least k different people in the window. */
  phrasings: { query: string; searchers: number }[];
  facets: { colours: { value: string; searchers: number }[]; usage: { value: string; searchers: number }[] };
}

export const OPPORTUNITY_LABEL: Record<OpportunityKind, string> = {
  SOURCE_NEW: 'Source new',
  RESTOCK: 'Restock',
  EXPAND_RANGE: 'Expand range',
  IMPROVE_LISTINGS: 'Improve listings',
};
