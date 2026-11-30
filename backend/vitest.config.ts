import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Pick up TEST_DATABASE_URL from the repo-root .env when it isn't set in the shell.
const rootEnv = resolve(import.meta.dirname, '../.env');
if (!process.env.TEST_DATABASE_URL && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgresql://threadkart:threadkart@localhost:5432/threadkart_test';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/global-setup.ts'],
    setupFiles: ['./tests/setup.ts'],
    // Integration tests share one database: run files sequentially.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DB,
      JWT_ACCESS_SECRET: 'test-access-secret-that-is-at-least-32-chars',
      ANALYTICS_HASH_SECRET: 'test-analytics-secret-at-least-32-characters',
      FRONTEND_ORIGIN: 'http://localhost:5173',
      CATALOGUE_CACHE_SECONDS: '0', // tests change the catalogue and read counts straight back
      JWT_ACCESS_TTL_SECONDS: '900',
      // tests/image-search.test.ts runs a stub AI service on this port
      AI_SERVICE_URL: 'http://127.0.0.1:18765',
      AI_SERVICE_TOKEN: 'test-ai-service-token-at-least-32-chars',
    },
  },
});
