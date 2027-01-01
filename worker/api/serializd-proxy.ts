import { matchSerializdRoute, serializdRoutes } from '@/lib/http/worker-api/serializd';
import {
  SERIALIZD_APP_HEADERS,
  SERIALIZD_UPSTREAM_BASE_URL,
  SERIALIZD_WEB_PROXY_BASE_URL,
  serializdRequestUrl,
} from '@/lib/providers/serializd/config';

/**
 * Approved same-origin relay for exact Serializd paths and methods. Only Authorization crosses
 * from the client. Keep upstream responses JSON, omit CORS, and never log requests or
 * credentials.
 */

const PROXY_PREFIX = SERIALIZD_WEB_PROXY_BASE_URL;
const MAX_BODY_BYTES = 64 * 1024;
// The full editor retains up to 500 rich entries, including their notes.
const MAX_LIST_EDIT_BYTES = 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

type UpstreamFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Reject traversal, protocol-relative, and absolute-URL sub-paths outright. */
function isUnsafePath(path: string): boolean {
  return (
    path === '/' ||
    path.includes('..') ||
    path.includes('//') ||
    path.includes('\\') ||
    /^[a-z]+:/i.test(path.slice(1))
  );
}

function jsonResponse(status: number, payload: string): Response {
  return new Response(payload, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      // Deliberately NO Access-Control-Allow-Origin: same-origin needs none,
      // and its absence stops any foreign site's browser from using this relay
      // as a CORS bypass (R14).
    },
  });
}

function jsonError(status: number, message: string): Response {
  return jsonResponse(status, JSON.stringify({ error: message }));
}

export function isSerializdProxyRequest(url: URL): boolean {
  return url.pathname.startsWith(`${PROXY_PREFIX}/`);
}

/** Relay an allowlisted Serializd request through the Worker. */
export async function handleSerializdProxy(
  request: Request,
  upstreamFetch: UpstreamFetch = globalThis.fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const subPath = url.pathname.slice(PROXY_PREFIX.length);
  const method = request.method.toUpperCase();

  if (isUnsafePath(subPath)) return jsonError(404, 'not found');

  const rule = matchSerializdRoute(subPath);
  if (rule == null) return jsonError(404, 'not found');
  if (rule.method !== method) return jsonError(405, 'method not allowed');
  if ([...url.searchParams.keys()].some((key) => !rule.query.includes(key))) {
    return jsonError(400, 'query not allowed');
  }

  let body: ArrayBuffer | undefined;
  if (method === 'POST') {
    const limit = rule === serializdRoutes.editList ? MAX_LIST_EDIT_BYTES : MAX_BODY_BYTES;
    // Reject a declared oversize body unread; the byteLength check below still
    // runs because Content-Length can be absent or wrong.
    const declared = Number(request.headers.get('Content-Length') ?? NaN);
    if (Number.isFinite(declared) && declared > limit) return jsonError(413, 'request too large');
    body = await request.arrayBuffer();
    if (body.byteLength > limit) return jsonError(413, 'request too large');
  }

  // Forward ONLY Authorization — never the incoming Cookie or any other client
  // header. The app headers are attached here (the browser can't set them).
  const authorization = request.headers.get('Authorization');
  const headers: Record<string, string> = {
    ...SERIALIZD_APP_HEADERS,
    'Content-Type': 'application/json',
    ...(authorization != null ? { Authorization: authorization } : {}),
  };

  const upstreamUrl = `${serializdRequestUrl(SERIALIZD_UPSTREAM_BASE_URL, subPath)}${url.search}`;

  let upstream: Response;
  try {
    upstream = await upstreamFetch(upstreamUrl, {
      method,
      headers,
      ...(body != null && body.byteLength > 0 ? { body } : {}),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    // Timeout / network failure. Never log the body or Authorization.
    return jsonError(504, 'upstream unavailable');
  }

  // Relay the status, but force JSON: a Render cold-start can serve an HTML 502
  // — never relay a foreign HTML body verbatim under the app origin (R14).
  const contentType = upstream.headers.get('content-type') ?? '';
  const text = await upstream.text();
  const payload =
    contentType.includes('application/json') && text !== ''
      ? text
      : JSON.stringify({ error: 'upstream error' });
  return jsonResponse(upstream.status, payload);
}
