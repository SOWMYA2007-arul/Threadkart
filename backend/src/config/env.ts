/**
 * Loads and validates environment variables once at startup.
 * The process refuses to boot with a missing or weak secret, which is better than
 * failing later in production.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// Load the repo-root .env for local development (Node >= 20.12 built-in, no dotenv needed).
// Real environment variables always win over the file.
const rootEnv = resolve(import.meta.dirname, '../../../.env');
const rootEnvFromDist = resolve(import.meta.dirname, '../../../../.env');
for (const file of [rootEnv, rootEnvFromDist]) {
  if (process.env.NODE_ENV !== 'test' && existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  BACKEND_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

  /** Comma-separated list. The first entry is used to build links in emails. */
  FRONTEND_ORIGIN: z.string().default('http://localhost:5173'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(7),
  COOKIE_SECURE: bool.optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Login/register attempts per IP per 15 minutes. Raise only for local end-to-end runs. */
  /** How often product_popularity (popular sort, trending) is recomputed. 0 disables the timer. */
  /** Seconds to cache catalogue totals and facet counts (never the products themselves). 0 disables. */
  CATALOGUE_CACHE_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
  POPULARITY_REFRESH_MINUTES: z.coerce.number().min(0).max(1440).default(10),
  AUTH_CREDENTIAL_LIMIT: z.coerce.number().int().min(5).max(1000).default(20),

  /** Count clearly-flagged synthetic seed events in Trending (never in production by default). */
  INCLUDE_SYNTHETIC_EVENTS: bool.optional(),
  /** Serve generated sample swatch images from database/seeds/images at /media/seed. */
  SERVE_SAMPLE_MEDIA: bool.optional(),

  ANALYTICS_HASH_SECRET: z.string().min(32, 'ANALYTICS_HASH_SECRET must be at least 32 characters'),

  /** 'mock' simulates the gateway locally with identical signature maths; 'razorpay' uses Razorpay (test keys in dev). */
  PAYMENT_PROVIDER: z.enum(['mock', 'razorpay']).optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  /** Minutes a checkout holds stock while waiting for payment. */
  RESERVATION_MINUTES: z.coerce.number().int().min(2).max(120).default(15),

  STORAGE_DRIVER: z.enum(['local', 'cloudinary']).optional(),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),

  /** Python AI service (FastAPI). Image search and later AI features are disabled (503) when the token is unset. */
  /** Demand Intelligence: never show a number computed from fewer distinct people (same value as the AI service). */
  DEMAND_MIN_USERS: z.coerce.number().int().min(3).max(100).default(5),
  DEMAND_TIMEZONE: z.string().default('Asia/Kolkata'),

  AI_SERVICE_URL: z.url().default('http://127.0.0.1:8000'),
  AI_SERVICE_TOKEN: z.string().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  /** Option 2A: also match typed searches against product IMAGES (CLIP text-to-image), fused with keyword search. */
  TEXT_VISUAL_SEARCH: bool.optional(),
  /** How many visual matches are fused with the keyword results (1-60). */
  TEXT_VISUAL_LIMIT: z.coerce.number().int().min(1).max(60).default(24),
  /** Keyword results are never held up longer than this waiting for the AI service. */
  TEXT_VISUAL_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(2500),
  /** Option 2C: re-order the top results by the kind of garment, colour and pattern asked for (text and photo search). */
  SEARCH_RERANK: bool.optional(),
  /** Option 2D: a colour named in a text search ("lehenga in red") becomes a filter, like the Colour filter. */
  TEXT_COLOUR_FILTER: bool.optional(),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().default('ThreadKart <no-reply@threadkart.local>'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

// An empty value means "not set" (.env.example lists every key with an empty value, e.g. PAYMENT_PROVIDER=).
const parsed = schema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== '')));
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
  console.error(`Invalid environment configuration:\n${lines.join('\n')}`);
  process.exit(1);
}

const raw = parsed.data;

const paymentProvider = raw.PAYMENT_PROVIDER ?? (raw.RAZORPAY_KEY_ID && raw.RAZORPAY_KEY_SECRET ? 'razorpay' : 'mock');
const problems: string[] = [];
if (paymentProvider === 'razorpay' && (!raw.RAZORPAY_KEY_ID || !raw.RAZORPAY_KEY_SECRET || !raw.RAZORPAY_WEBHOOK_SECRET)) {
  problems.push('PAYMENT_PROVIDER=razorpay needs RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET');
}
if (raw.NODE_ENV === 'production' && paymentProvider === 'mock') problems.push('The mock payment provider cannot be used in production');
if (raw.NODE_ENV === 'production' && raw.AUTH_CREDENTIAL_LIMIT > 50) problems.push('AUTH_CREDENTIAL_LIMIT above 50 weakens brute-force protection in production');
const hasCloudinary = Boolean(raw.CLOUDINARY_CLOUD_NAME && raw.CLOUDINARY_API_KEY && raw.CLOUDINARY_API_SECRET);
const storageDriver = raw.STORAGE_DRIVER ?? (hasCloudinary ? 'cloudinary' : 'local');
if (storageDriver === 'cloudinary' && !hasCloudinary) problems.push('STORAGE_DRIVER=cloudinary needs CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET');
if (raw.NODE_ENV === 'production' && storageDriver === 'local') problems.push('Local file storage cannot be used in production; configure Cloudinary');
const aiToken = raw.AI_SERVICE_TOKEN && !raw.AI_SERVICE_TOKEN.startsWith('replace-with') ? raw.AI_SERVICE_TOKEN : undefined;
if (aiToken && aiToken.length < 32) problems.push('AI_SERVICE_TOKEN must be at least 32 characters');
if (raw.NODE_ENV === 'production') {
  if (raw.COOKIE_SECURE === false) problems.push('COOKIE_SECURE=false is not allowed in production (session cookies must only travel over HTTPS)');
  const plain = raw.FRONTEND_ORIGIN.split(',').map((o) => o.trim()).filter((o) => o && !o.startsWith('https://'));
  if (plain.length) problems.push(`FRONTEND_ORIGIN must use https:// in production (got ${plain.join(', ')})`);
}
if (problems.length) {
  console.error(`Invalid environment configuration:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}

export const env = {
  ...raw,
  isProd: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  frontendOrigins: raw.FRONTEND_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean),
  appBaseUrl: raw.FRONTEND_ORIGIN.split(',')[0]!.trim(),
  cookieSecure: raw.COOKIE_SECURE ?? raw.NODE_ENV === 'production',
  includeSyntheticEvents: raw.INCLUDE_SYNTHETIC_EVENTS ?? raw.NODE_ENV !== 'production',
  serveSampleMedia: raw.SERVE_SAMPLE_MEDIA ?? raw.NODE_ENV !== 'production',
  paymentProvider,
  storageDriver,
  aiServiceToken: aiToken,
  textVisualSearch: raw.TEXT_VISUAL_SEARCH ?? true,
  searchRerank: raw.SEARCH_RERANK ?? true,
  textColourFilter: raw.TEXT_COLOUR_FILTER ?? true,
} as const;

export type Env = typeof env;
