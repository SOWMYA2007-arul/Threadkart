import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { closePool } from './db/pool.js';
import { refreshPopularity } from './lib/popularity.js';
import { expirePendingOrders } from './modules/orders/orders.service.js';

const app = createApp();
const server = app.listen(env.BACKEND_PORT, () => {
  logger.info(`ThreadKart API listening on http://localhost:${env.BACKEND_PORT}`);
  if (!env.isProd) logger.info(`API docs: http://localhost:${env.BACKEND_PORT}/api/docs`);
});

// Release stock held by unpaid orders once their payment window closes.
// (Single instance: a timer is enough. With several instances, the SKIP LOCKED query keeps it safe.)
const sweeper = setInterval(() => {
  expirePendingOrders().then((n) => n && logger.info({ expired: n }, 'expired unpaid orders'), (err) => logger.error({ err }, 'expiry sweep failed'));
}, 60_000);
sweeper.unref();

// Precomputed popularity for the "popular" sort and trending: refresh at start-up, then on a timer.
const refreshRanking = () => refreshPopularity().catch((err) => logger.error({ err }, 'popularity refresh failed'));
void refreshRanking();
const ranking = env.POPULARITY_REFRESH_MINUTES > 0 ? setInterval(refreshRanking, env.POPULARITY_REFRESH_MINUTES * 60_000) : null;
ranking?.unref();

/** Graceful shutdown: stop accepting connections, finish in-flight requests, close the DB pool. */
function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  clearInterval(sweeper);
  if (ranking) clearInterval(ranking);
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
