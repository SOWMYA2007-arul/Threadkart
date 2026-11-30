import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Same-origin in development: the browser talks to :5173 and Vite forwards /api to the
    // backend, so cookies are first-party and no CORS setup is needed locally.
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: false },
      '/media': { target: 'http://localhost:4000', changeOrigin: false },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
