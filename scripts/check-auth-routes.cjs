// A fresh build has no administrator. Never ship its setup redirects as static pages.
const { routes } = require('../.next/prerender-manifest.json');
for (const route of ['/setup', '/login', '/dashboard']) {
  if (Object.hasOwn(routes, route)) {
    throw new Error(`Unexpected prerender of ${route}: authentication must run per request`);
  }
}
