/**
 * `npm run demo:reset`: rebuilds the sample catalogue and the demo customers, orders and reviews.
 *
 * Demo orders are paid through the built-in test gateway inside this script's own in-process
 * server, never through Razorpay. So PAYMENT_PROVIDER is set to `mock` for this process only,
 * before the config is loaded (real environment variables win over .env). Your running app and
 * its .env (e.g. Razorpay test keys) are not changed.
 */
if (process.env.PAYMENT_PROVIDER !== 'mock') {
  if (process.env.PAYMENT_PROVIDER || process.env.RAZORPAY_KEY_ID) {
    console.log('note: demo orders use the built-in test gateway; your .env payment settings are left as they are.');
  }
  process.env.PAYMENT_PROVIDER = 'mock';
}
// Quiet request logs: the script makes a few thousand API calls. DEMO_VERBOSE=1 shows them.
if (!process.env.DEMO_VERBOSE) process.env.LOG_LEVEL = 'warn';
const { main } = await import('./seed-demo.js');
await main(process.argv.slice(2));
