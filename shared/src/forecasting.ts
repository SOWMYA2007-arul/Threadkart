/** Price and demand forecasting: seller and admin contracts. Forecasts are estimates with ranges, never guarantees. */

export type ForecastRisk = 'HIGH' | 'MEDIUM' | 'LOW';
export type InsightKind = 'STOCKOUT' | 'OVERSTOCK' | 'DEMAND_UP' | 'DEMAND_DOWN' | 'PEAK' | 'PRICE' | 'SHORT_HISTORY';

export interface ForecastRunInfo {
  id: string;
  model: string;
  modelLabel: string;
  /** True when the forecast was trained on clearly labelled simulated sales history. */
  usesSynthetic: boolean;
  finishedAt: string;
  horizonWeeks: number;
  historyFrom: string;
  historyTo: string;
}

export interface ForecastInsight {
  kind: InsightKind;
  tone: 'warning' | 'info' | 'success';
  title: string;
  text: string;
}

export interface SellerForecastRow {
  productId: string;
  name: string;
  slug: string;
  unit: 'METRE' | 'PIECE' | 'SET';
  image: string | null;
  stock: number;
  lastPeriod: number;
  expected: number;
  lower: number;
  upper: number;
  changePct: number | null;
  stockoutProb: number;
  stockoutWeek: string | null;
  risk: ForecastRisk;
  weeksOfCover: number | null;
  peakWeek: string | null;
  peakReason: string | null;
  topInsight: ForecastInsight | null;
}

export interface SellerForecastList {
  run: ForecastRunInfo | null;
  /** Why there is no forecast yet, when run is null. */
  reason: string | null;
  products: SellerForecastRow[];
  /** Active products without enough sales history to forecast. */
  withoutForecast: number;
}

export interface ForecastPoint {
  week: string; // Monday
  median: number;
  lower: number; // 10th percentile
  upper: number; // 90th percentile
  stockoutRisk: number | null;
}

export interface PricePosition {
  material: string;
  /** Market index per metre at its latest week (rupees). */
  market: number;
  yours: number;
  differencePct: number;
  changePerYearPct: number;
  changePerYearRangePct: [number, number];
  history: { week: string; median: number; p25: number; p75: number }[];
  projection: { week: string; median: number; lower: number; upper: number }[];
  sellersPerWeek: number;
}

export interface SellerForecastDetail {
  run: ForecastRunInfo;
  product: SellerForecastRow;
  history: { week: string; qty: number }[];
  forecast: ForecastPoint[];
  insights: ForecastInsight[];
  /** Average demand by month relative to the yearly average (1 = average), from up to 2 years of history. */
  seasonality: Record<string, number>;
  price: PricePosition | null;
}

export interface ModelScore {
  name: string;
  label: string;
  wape: number;
  mae: number;
  rmse: number;
  mase: number;
  bias: number;
  wapeByHorizon: number[];
  baseline: boolean;
}

export interface AdminForecastOverview {
  run: ForecastRunInfo | null;
  reason: string | null;
  source: 'ORDERS' | 'SYNTHETIC' | null;
  backtest: { from: string; to: string } | null;
  models: ModelScore[];
  selected: string | null;
  selectedBy: string | null;
  minGainPct: number | null;
  intervals: { weeklyCoverage: number; totalCoverage: number; alpha: number; sigma: number; heldOut: number } | null;
  importance: { feature: string; share: number }[];
  risk: { high: number; medium: number; low: number };
  categories: { category: string; products: number; expected: number; lastPeriod: number; highRisk: number }[];
  priceTrends: { material: string; market: number; changePerYearPct: number; changePerYearRangePct: [number, number]; weeks: number }[];
}

// ---------------------------------------------------------------- market insights (next month)

/** One product's outlook: the last 4 weeks sold vs the next 4 weeks forecast. */
export interface OutlookRow {
  productId: string;
  name: string;
  slug: string;
  category: string;
  image: string | null;
  unit: string;
  last4: number;
  next4: number;
  low4: number;
  high4: number;
  /** (next4 − last4) / last4, e.g. 0.35 = +35%. */
  change: number;
  /** Festival or season that drives a peak inside the next 4 weeks, if any. */
  reason: string | null;
  seller?: string;
}

/** How much of one colour/size to hold for the next 4 weeks, and how much to reorder. */
export interface StockPlanRow {
  productId: string;
  variantId: string;
  name: string;
  variant: string;
  unit: string;
  available: number;
  /** Expected sales of this variant over the next 4 weeks (its share of the product forecast). */
  next4: number;
  /** Stock to hold: the 90th-percentile demand over 4 weeks (2 weeks to restock + 2 weeks' buffer). */
  recommended: number;
  reorder: number;
  /** Days the current stock lasts at the expected rate. */
  daysOfCover: number | null;
}

export interface CategoryTrend {
  /** 'group': a top-level group (e.g. Women's Ethnic Wear) rolled up from its categories. */
  level: 'group' | 'category';
  slug: string;
  name: string;
  group: string | null;
  unit: string;
  prev4: number;
  last4: number;
  next4: number;
  /** last 4 weeks vs the 4 before. */
  recentChange: number;
  /** next 4 weeks (forecast) vs the last 4. */
  nextChange: number;
  products: number;
  sellers: number;
}

export interface MarketInsights {
  run: ForecastRunInfo;
  window: { lastFrom: string; lastTo: string; nextFrom: string; nextTo: string };
  rising: OutlookRow[];
  declining: OutlookRow[];
  stockPlan: StockPlanRow[];
  categories: CategoryTrend[];
  /** Categories are only shown when at least this many sellers sell in them (seller view). */
  minSellers: number;
}
