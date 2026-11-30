import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { aiRequest } from '../../lib/aiClient.js';
import { writeAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { loadSeller, seller } from '../seller/context.js';
import { adminForecastOverview, sellerForecastDetail, sellerForecasts } from './forecast.service.js';
import { marketInsights } from './insights.service.js';

export function forecastRouter(): Router {
  const r = Router();
  const sellerOnly = [authenticate, requireRole('SELLER'), loadSeller];
  const adminOnly = [authenticate, requireRole('ADMIN')];

  // A seller's own products only (seller id from the token, never from the request).
  r.get('/seller/forecasts', ...sellerOnly, async (req, res) => {
    res.json(await sellerForecasts(seller(req).id));
  });
  r.get('/seller/forecasts/:productId', ...sellerOnly, async (req, res) => {
    res.json(await sellerForecastDetail(seller(req).id, z.uuid().parse(req.params.productId)));
  });

  // Next-month outlook, stock plan and category trends (own products only; categories need 3+ sellers).
  r.get('/seller/insights', ...sellerOnly, async (req, res) => {
    res.json({ insights: await marketInsights({ sellerId: seller(req).id }) });
  });
  r.get('/admin/insights', ...adminOnly, async (_req, res) => {
    res.json({ insights: await marketInsights() });
  });

  r.get('/admin/forecasts', ...adminOnly, async (_req, res) => {
    res.json(await adminForecastOverview());
  });
  r.post('/admin/forecasts/run', ...adminOnly, async (req, res) => {
    const out = await aiRequest<Record<string, unknown>>('/v1/forecasting/run', {
      method: 'POST',
      json: {},
      timeoutMs: 600_000,
      unavailableMessage: 'Running a forecast needs the AI service (or a run is already in progress). The last forecast is still shown.',
    });
    await writeAudit(pool, { actorUserId: req.auth!.userId, actorRole: 'ADMIN', action: 'FORECAST_RUN', entityType: 'forecast_run', entityId: String(out.runId ?? ''), after: out, ip: req.ip ?? null });
    res.json(out);
  });
  /** Development only: labelled SYNTHETIC sales history so forecasting can be shown before 26 weeks of real orders. */
  r.post('/admin/forecasts/demo-history', ...adminOnly, async (req, res) => {
    if (env.isProd) throw new AppError(403, 'FORBIDDEN', 'Synthetic sales history is never written in production.');
    const out = await aiRequest<Record<string, unknown>>('/v1/forecasting/demo-history', {
      method: 'POST',
      json: {},
      timeoutMs: 300_000,
      unavailableMessage: 'Creating demo history needs the AI service. Start it (see SETUP §10) and try again.',
    });
    await writeAudit(pool, { actorUserId: req.auth!.userId, actorRole: 'ADMIN', action: 'FORECAST_DEMO_HISTORY', entityType: 'sales_daily', entityId: 'SYNTHETIC', after: out, ip: req.ip ?? null });
    res.json(out);
  });
  return r;
}
