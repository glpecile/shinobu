import { SIMKL_API_BASE_URL, simklStandardParams } from '@/lib/providers/simkl/config';
import type { SimklLookupParams } from '@/lib/providers/simkl/reads';

export const SIMKL_PUBLIC_ID_PATH = '/api/simkl/public-id';
// oxlint-disable-next-line shinobu/no-provider-literals
export const SIMKL_PUBLIC_ID_KEYS = ['anilist', 'mal', 'tmdb', 'imdb', 'tvdb'] as const;

export function simklPublicIdParams(params: SimklLookupParams): URLSearchParams | null {
  for (const key of SIMKL_PUBLIC_ID_KEYS) {
    const value = params[key];
    if (value == null) continue;
    if (key === 'tmdb' && params.type == null) return null;
    const query = new URLSearchParams({ [key]: String(value) });
    if (params.type != null) query.set('type', params.type);
    return query;
  }
  return null;
}

export function simklRedirectUrl(clientId: string, params: URLSearchParams): string {
  const url = new URL('/redirect', SIMKL_API_BASE_URL);
  url.search = params.toString();
  url.searchParams.set('to', 'Simkl');
  for (const [key, value] of Object.entries(simklStandardParams(clientId))) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function simklRedirectId(location: string | null): number | null {
  if (location == null) return null;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  if (url.origin !== 'https://simkl.com') return null;
  const match = /^\/(?:anime|tv|movies)\/([1-9]\d*)(?:\/|$)/.exec(url.pathname);
  const id = match == null ? NaN : Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}
