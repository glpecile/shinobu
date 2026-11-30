import { anilistClientId } from '@/lib/providers/anilist/config';
import { hardcoverClientId } from '@/lib/providers/hardcover/config';
import { simklClientId } from '@/lib/providers/simkl/config';
import { traktClientId, traktClientSecret } from '@/lib/providers/trakt/config';
import { Provider, type ProviderId } from '@/lib/providers/types';

import { getProviderClientId, getProviderClientSecret } from './tokens';

/**
 * The bundled id when the build ships one, else the id the user entered in
 * `ClientIdSetup`. For providers whose public client needs no secret. Connect
 * buttons call it with their stored id, so the form and requests agree.
 */
export function bundledElseEntered(bundled: string, entered: string | null): string {
  return bundled !== '' ? bundled : (entered ?? '');
}

/**
 * Single object that maps every provider to its API client id resolver.
 * Nothing in the app should call `process.env.EXPO_PUBLIC_*` directly for
 * provider credentials; this registry is the source of truth and also reads
 * any in-app override the user has entered (todos/009, no env-file edits).
 */
export const providerClientIds: Record<ProviderId, () => string> = {
  trakt: () => getProviderClientId(Provider.Trakt) ?? traktClientId(),
  // Implicit grant (plan 0011), so no secret.
  anilist: () => bundledElseEntered(anilistClientId(), getProviderClientId(Provider.AniList)),
  letterboxd: () => '',
  // No OAuth app registration (plan 0017): Serializd auth is a bearer token
  // captured from the sign-in WebView (native) or exchanged from the
  // email/password `/login` form (web) — no client id.
  serializd: () => '',
  // App-owned public PKCE client id (plan 0034 KTD-1 — no secret exists).
  // Trakt-style precedence: an in-app override wins, else the bundled env id.
  simkl: () => getProviderClientId(Provider.Simkl) ?? simklClientId(),
  // PKCE, no secret. A user's own app registers the same redirect URIs
  // (`hardcoverRedirectUris`), so its id completes a connect too.
  hardcover: () => bundledElseEntered(hardcoverClientId(), getProviderClientId(Provider.Hardcover)),
};

export function getClientIdForProvider(id: ProviderId): string {
  return providerClientIds[id]();
}

/**
 * Client-secret counterpart. An in-app client id must travel with *its own*
 * secret: pairing a user-entered id with the env-baked secret makes every
 * token exchange fail `invalid_client` (public reads still work, which hides
 * the mismatch until connect time).
 */
export const providerClientSecrets: Record<ProviderId, () => string> = {
  trakt: () =>
    getProviderClientId(Provider.Trakt) != null
      ? (getProviderClientSecret(Provider.Trakt) ?? '')
      : traktClientSecret(),
  anilist: () => '',
  letterboxd: () => '',
  serializd: () => '',
  // Permanently '' by design: Simkl uses PKCE (plan 0034 KTD-1), which has no
  // client secret — like AniList's implicit grant above.
  simkl: () => '',
  hardcover: () => '',
};

export function getClientSecretForProvider(id: ProviderId): string {
  return providerClientSecrets[id]();
}
