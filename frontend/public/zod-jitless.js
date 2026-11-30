// Loaded by index.html before the app's modules. Our Content-Security-Policy forbids eval; by
// default zod probes for it (`new Function`) whenever a schema is created, and the browser reports
// a CSP violation each time. Jitless mode skips the probe and validates the same way.
// (zod reads this global when it loads, so it has to be set before any module runs.)
globalThis.__zod_globalConfig = Object.assign(globalThis.__zod_globalConfig || {}, { jitless: true });
