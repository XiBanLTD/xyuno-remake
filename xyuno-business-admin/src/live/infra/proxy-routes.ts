/** Same-origin browser prefix of the v1 (remake) management target. The dev proxy and Nginx
 * rewrite it to the unchanged backend paths, so backend routing, signatures and stored
 * idempotency fingerprints keep seeing /admin/v1/* and /api/*. v0 keeps /business-targets/v0/*. */
export const v1ApiPrefix = "/api/v1";

/** Business Admin server segments, served by the backend under /admin/v1. */
const businessSegments = "product|capabilities|tasks|actions";

/** Service Admin control-plane routes reachable from Business Admin, relative to /api or /api/v1. */
export const controlPlaneRoutes = "service-connections(?:/capabilities|/diagnostics|/certificates(?:/[A-Za-z0-9_-]+/download)?|/clients(?:/requests/lookup|/[A-Za-z0-9_-]+(?:/diagnostics|/certificates(?:/generate)?|/tests|/activations|/reconcile|/resume|/restorations|/download)?)?|/authorization(?:/(?:business-to-client|client-to-business))?|/catalog|/requests/lookup|/[0-9a-f-]+(?:/audit|/revisions(?:/[1-9][0-9]*/discard)?|/tests(?:/[0-9a-f-]+)?|/activations|/restorations|/operations/[0-9a-f-]+(?:/reconcile|/resume)?)?)?|admin-auth/(?:config|login/(?:password|token|sms)|sms/challenges|me|profile|logout|reauth)|admin-users(?:/[A-Za-z0-9_.%-]+(?:/phone/(?:challenges|confirm(?:/[a-fA-F0-9-]{36})?)|/password-setup(?:/[A-Za-z0-9_-]+)?|/sessions(?:/revoke-all)?)?)?";

/** Proxy key (regular expression source) for the control plane mounted at `prefix`. */
export const controlPlaneProxyKey = (prefix: "/api" | typeof v1ApiPrefix) => `^${prefix}/(?:${controlPlaneRoutes})(?:\\?.*)?$`;
export const v1BusinessProxyKey = `^${v1ApiPrefix}/(?:${businessSegments})(?:/|\\?|$)`;

/** The admin session cookie is scoped by the control plane to its backend path. */
export const adminAuthCookiePaths = { backend: "/api/admin-auth", browser: `${v1ApiPrefix}/admin-auth` } as const;

/** Maps a browser /api/v1 path (query included, bytes untouched) to the backend path. */
export function v1BackendPath(path: string): string {
  if (path !== v1ApiPrefix && !path.startsWith(v1ApiPrefix + "/") && !path.startsWith(v1ApiPrefix + "?")) return path;
  const rest = path.slice(v1ApiPrefix.length);
  return new RegExp(`^/(?:${businessSegments})(?:[/?]|$)`).test(rest) ? "/admin/v1" + rest : "/api" + rest;
}
