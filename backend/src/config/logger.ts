import { pino } from 'pino';
import { env } from './env.js';

/**
 * Structured JSON logs. Secrets that might appear in request logs are redacted.
 * For pretty local output: npm run dev | npx pino-pretty
 */
export const logger = pino({
  level: env.isTest ? (process.env.TEST_LOG_LEVEL ?? 'silent') : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.newPassword',
      '*.currentPassword',
      '*.token',
    ],
    censor: '[redacted]',
  },
});
