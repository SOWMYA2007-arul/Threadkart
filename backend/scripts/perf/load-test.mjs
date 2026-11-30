/* global process, fetch, console */
/**
 * Load test for the public catalogue API (autocannon: 20 connections, 15 s per scenario).
 *   npm run perf:load -w @threadkart/backend -- http://localhost:4000
 * Note: the credential and event endpoints are rate-limited, so they're deliberately not included.
 */
import autocannon from 'autocannon';
const base = process.argv[2];
const first = await (await fetch(`${base}/api/v1/products?pageSize=1`)).json();
const p = first.items[0];
const scenarios = [
  ['health', '/api/v1/health'],
  ['categories', '/api/v1/categories'],
  ['browse (page 1)', '/api/v1/products?pageSize=24'],
  ['browse + filters', '/api/v1/products?pageSize=24&material=COTTON&priceMax=600&sort=price_asc'],
  ['text search "cotton"', '/api/v1/products?q=cotton&pageSize=24'],
  ['text search "banarasi silk saree"', '/api/v1/products?q=banarasi%20silk%20saree&pageSize=24'],
  ['product page', `/api/v1/products/${p.id}`],
  ['discover', '/api/v1/discover'],
];
const rows = [];
for (const [name, path] of scenarios) {
  const r = await autocannon({ url: base + path, connections: 20, duration: 15, headers: { accept: 'application/json' } });
  rows.push({ name, rps: Math.round(r.requests.average), p50: r.latency.p50, p97_5: r.latency.p97_5, p99: r.latency.p99, errors: r.errors + r.non2xx });
}
console.table(rows);
console.log(JSON.stringify(rows));
