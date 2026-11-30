/**
 * Builds the Express application. Kept separate from server.ts so tests can create
 * an app instance without opening a network port.
 */
import { assistantRouter } from './modules/ai/assistant.routes.js';
import { imageSearchRouter } from './modules/ai/imageSearch.routes.js';
import { demandRouter } from './modules/admin/demand.routes.js';
import { forecastRouter } from './modules/forecasting/forecast.routes.js';
import { matchingRouter } from './modules/ai/matching.routes.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { openapi } from './docs/openapi.js';
import { UPLOAD_ROOT } from './lib/storage.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { catalogueRouter } from './modules/catalogue/catalogue.routes.js';
import { commerceRouter } from './modules/commerce/commerce.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { ordersRouter } from './modules/orders/orders.routes.js';
import { paymentsRouter, paymentWebhookRouter } from './modules/payments/payments.routes.js';
import { reviewsRouter } from './modules/reviews/reviews.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { sellerRouter } from './modules/seller/seller.routes.js';
import { usersRouter } from './modules/users/users.routes.js';

export interface AppOptions {
  credentialRateLimit?: number;
}

export function createApp(opts: AppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY); // number of reverse proxies in front (0 locally)

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
    }),
  );

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.frontendOrigins.includes(origin)),
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy'],
    }),
  );
  // The payment webhook must see the raw body (its HMAC covers the exact bytes), so it is
  // mounted before the JSON parser.
  app.use('/api/v1', paymentWebhookRouter());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use('/health', healthRouter());
  api.use('/auth', authRouter({ credentialLimit: opts.credentialRateLimit ?? env.AUTH_CREDENTIAL_LIMIT }));
  api.use('/users', usersRouter());
  api.use('/', catalogueRouter());
  api.use('/', reviewsRouter());
  api.use('/', commerceRouter());
  api.use('/', ordersRouter());
  api.use('/', paymentsRouter());
  api.use('/', notificationsRouter());
  api.use('/', imageSearchRouter());
  api.use('/', assistantRouter());
  api.use('/', matchingRouter());
  api.use('/', demandRouter());
  api.use('/', forecastRouter());
  api.use('/seller', sellerRouter());
  api.use('/admin', adminRouter());
  api.get('/openapi.json', (_req, res) => {
    res.json(openapi);
  });
  app.use('/api/v1', api);

  // Generated sample swatches (development/demo). Real images come from Cloudinary in Phase 4.
  // Locally stored uploads (product images only; private documents are never served here).
  app.use('/media/uploads', helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }), express.static(resolve(UPLOAD_ROOT, 'public'), { maxAge: '30d', index: false, dotfiles: 'deny' }));
  const seedMedia = [resolve(import.meta.dirname, '../../database/seeds/images'), resolve(import.meta.dirname, '../../../database/seeds/images')].find(existsSync);
  if (env.serveSampleMedia && seedMedia) {
    // Real photos dropped into database/seeds/photos/ (same file names) take precedence over the
    // rendered illustrations, with no re-seed needed. Not immutable, so a swap shows up within a day.
    const sampleCors = helmet.crossOriginResourcePolicy({ policy: 'cross-origin' });
    const seedPhotos = resolve(seedMedia, '../photos');
    if (existsSync(seedPhotos)) app.use('/media/seed', sampleCors, express.static(seedPhotos, { maxAge: '1d', index: false }));
    app.use('/media/seed', sampleCors, express.static(seedMedia, { maxAge: '1d', index: false }));
  }

  if (!env.isProd) {
    // Swagger UI needs inline scripts/styles, so relax CSP for this route only.
    app.use('/api/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openapi));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
