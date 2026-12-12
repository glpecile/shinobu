import { Provider } from '@/lib/providers/types';

import { getProviderSession } from './tokens';

// Personal detail keys change with the session without exposing tokens in devtools.
let lastAniListToken: string | undefined;
let sessionRevision = 0;

/** Counts AniList session changes. 0 on the server. */
export function aniListSessionRevision(): number {
  if (typeof window === 'undefined') return 0;
  const token = getProviderSession(Provider.AniList)?.accessToken;
  if (token !== lastAniListToken) {
    lastAniListToken = token;
    sessionRevision++;
  }
  return sessionRevision;
}
