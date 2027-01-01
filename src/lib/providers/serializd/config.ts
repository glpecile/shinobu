/**
 * Serializd URLs shared by native, web, and the Worker. Keep this module free of native
 * imports.
 */
/** The host that serializd.com calls. Its tokens and those of `serializd.onrender.com` work on both. */
const SERIALIZD_UPSTREAM_ORIGIN = 'https://serializddesktop.onrender.com';
export const SERIALIZD_UPSTREAM_BASE_URL = `${SERIALIZD_UPSTREAM_ORIGIN}/api`;

/** The URL of a route. Upstream, `/mobile` paths sit beside `/api`; the web proxy keeps one prefix. */
export function serializdRequestUrl(baseUrl: string, path: string): string {
  return baseUrl === SERIALIZD_UPSTREAM_BASE_URL && path.startsWith('/mobile/')
    ? `${SERIALIZD_UPSTREAM_ORIGIN}${path}`
    : `${baseUrl}${path}`;
}

/** The web front origin the API's CORS allowlist echoes and its app headers name. */
export const SERIALIZD_WEB_ORIGIN = 'https://www.serializd.com';

/** The page the native sign-in WebView loads (cookie capture, R4). */
export const SERIALIZD_SIGN_IN_URL = `${SERIALIZD_WEB_ORIGIN}/login`;

/** Same-origin path the web transport hits; the Worker proxy owns this prefix (KTD3). */
export const SERIALIZD_WEB_PROXY_BASE_URL = '/api/serializd';

/**
 * The three headers every *non-proxied* Serializd request needs (Appendix):
 * requests without them get generic 401s even for public data. The native
 * transport attaches them per request; the Worker proxy attaches them
 * server-side (the browser is forbidden from setting `Origin`/`Referer`).
 */
export const SERIALIZD_APP_HEADERS = {
  Origin: SERIALIZD_WEB_ORIGIN,
  Referer: SERIALIZD_WEB_ORIGIN,
  'X-Requested-With': 'serializd_vercel',
} as const;
