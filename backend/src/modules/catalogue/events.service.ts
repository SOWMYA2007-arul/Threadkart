/**
 * Search and product-interaction tracking for Demand Intelligence (Phase 8).
 * Separates the three kinds of demand from the start:
 *   search demand    -> search_events (+ result_count)
 *   unmet demand     -> search_events with result_count = 0
 *   purchase demand  -> product_events PURCHASE (Phase 3)
 * Events carry only an HMAC actor hash (see lib/actor.ts), never a user id.
 */
import type { ProductEventInput } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { normalizeQuery } from './search-text.js';

/** Repeated searches for the same text by the same actor within this window count once. */
const DEDUPE_MINUTES = 30;

export async function logSearch(opts: {
  actorHash: string;
  rawQuery: string;
  filters: Record<string, unknown>;
  resultCount: number;
}): Promise<number | null> {
  const normalized = normalizeQuery(opts.rawQuery);
  if (!normalized) return null;

  const { rows: qrows } = await pool.query<{ id: number }>(
    `INSERT INTO search_queries (normalized_query) VALUES ($1)
     ON CONFLICT (normalized_query) DO UPDATE SET last_seen_at = now()
     RETURNING id`,
    [normalized],
  );
  const queryId = qrows[0]!.id;

  // Re-use a recent identical search (e.g. user changed a filter or refreshed) and update its count.
  const { rows: recent } = await pool.query<{ id: number }>(
    `UPDATE search_events SET result_count = $3, filters = $4
      WHERE id = (SELECT id FROM search_events
                   WHERE actor_hash = $1 AND query_id = $2 AND search_type = 'KEYWORD'
                     AND created_at > now() - make_interval(mins => $5)
                   ORDER BY created_at DESC LIMIT 1)
      RETURNING id`,
    [opts.actorHash, queryId, opts.resultCount, JSON.stringify(opts.filters), DEDUPE_MINUTES],
  );
  if (recent[0]) return recent[0].id;

  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO search_events (actor_hash, query_id, raw_query, search_type, filters, result_count)
     VALUES ($1, $2, $3, 'KEYWORD', $4, $5) RETURNING id`,
    [opts.actorHash, queryId, opts.rawQuery.slice(0, 200), JSON.stringify(opts.filters), opts.resultCount],
  );
  return rows[0]!.id;
}

/** Returns false if the product isn't publicly visible (event ignored). */
export async function logProductEvent(actorHash: string, e: ProductEventInput): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO product_events (actor_hash, product_id, variant_id, event_type, source, search_event_id)
     SELECT $1, p.id,
            (SELECT v.id FROM product_variants v WHERE v.id = $3 AND v.product_id = p.id),
            $4, $5,
            -- attribution only if the search belongs to the same actor (prevents poisoning others' funnels)
            (SELECT se.id FROM search_events se WHERE se.id = $6 AND se.actor_hash = $1)
       FROM products p JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
      WHERE p.id = $2 AND p.status = 'ACTIVE'`,
    [actorHash, e.productId, e.variantId ?? null, e.type, e.source, e.searchEventId ?? null],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Image and assistant searches: never the photo or the message text, only what was understood/detected
 * (filters) and how many results came back.
 */
export async function logStructuredSearch(type: 'IMAGE' | 'ASSISTANT', actorHash: string, filters: Record<string, unknown>, resultCount: number): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO search_events (actor_hash, query_id, raw_query, search_type, filters, result_count) VALUES ($1, NULL, NULL, $2::search_type, $3, $4) RETURNING id`,
    [actorHash, type, JSON.stringify(filters), resultCount],
  );
  return rows[0]!.id;
}

export const logImageSearch = (actorHash: string, filters: Record<string, unknown>, resultCount: number) => logStructuredSearch('IMAGE', actorHash, filters, resultCount);
