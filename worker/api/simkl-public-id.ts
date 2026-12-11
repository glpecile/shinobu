import type { HttpFetch } from '@/lib/http/types';

import {
  SIMKL_PUBLIC_ID_KEYS,
  SIMKL_PUBLIC_ID_PATH,
  simklRedirectId,
  simklRedirectUrl,
} from '@/lib/http/worker-api/simkl';

export function isSimklPublicIdRequest(url: URL): boolean {
  return url.pathname === SIMKL_PUBLIC_ID_PATH;
}

export async function handleSimklPublicId(
  request: Request,
  upstreamFetch: HttpFetch = globalThis.fetch,
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  if (request.method !== 'GET')
    return Response.json({ error: 'method not allowed' }, { status: 405 });
  const keys = [...query.keys()];
  const ids = SIMKL_PUBLIC_ID_KEYS.filter((key) => query.has(key));
  const id = ids[0];
  if (
    ids.length !== 1 ||
    id == null ||
    keys.some((key) => ![...SIMKL_PUBLIC_ID_KEYS, 'client_id', 'type'].includes(key)) ||
    keys.some((key) => query.getAll(key).length !== 1) ||
    !query.get('client_id') ||
    !(id === 'imdb'
      ? /^tt\d+$/.test(query.get(id) ?? '')
      : /^[1-9]\d*$/.test(query.get(id) ?? '')) ||
    (query.has('type') && !['movie', 'show'].includes(query.get('type') ?? '')) ||
    (id === 'tmdb' && !query.has('type'))
  )
    return Response.json({ error: 'invalid lookup' }, { status: 400 });
  try {
    const response = await upstreamFetch(simklRedirectUrl(query.get('client_id') ?? '', query), {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 301) {
      return Response.json(
        { error: 'upstream error' },
        {
          status: response.status === 429 ? 429 : 502,
          headers: response.headers.has('Retry-After')
            ? { 'Retry-After': response.headers.get('Retry-After')! }
            : {},
        },
      );
    }
    return Response.json({ simklId: simklRedirectId(response.headers.get('Location')) });
  } catch {
    return Response.json({ error: 'upstream unavailable' }, { status: 504 });
  }
}
