import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';
import { ProviderAuthError, type ProviderError } from '@/lib/providers/errors';
import type { TokenStore } from '@/lib/providers/token-store';
import { Provider } from '@/lib/providers/types';
import type { ProviderSession } from '@/types/session';
import type { SimklDeps } from './deps';
import { simklHttp, type SimklHttpOptions } from './http';

const provider = Provider.Simkl;

export interface SimklTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export function toSession(token: SimklTokenResponse, previous?: ProviderSession): ProviderSession {
  const refreshToken = token.refresh_token ?? previous?.refreshToken;
  return {
    ...previous,
    accessToken: token.access_token,
    ...(refreshToken != null ? { refreshToken } : {}),
    ...(token.expires_in != null ? { expiresAt: Date.now() + token.expires_in * 1000 } : {}),
  };
}

const dead = () => new ProviderAuthError({ provider, refreshFailed: true });

/**
 * The session to send, or null. A V1 session has no refresh token and belongs
 * to the V1 client id, so it is never sent with the V2 one.
 */
export function usableSimklSession(tokens: TokenStore): ProviderSession | null {
  const session = tokens.get();
  return session?.refreshToken != null && session.reconnectNeeded !== true ? session : null;
}

function refusedGrant(error: ProviderError): boolean {
  return (
    error._tag === 'ProviderAuthError' ||
    (error._tag === 'ProviderNetworkError' && error.status === 400)
  );
}

function refreshSession(
  deps: SimklDeps,
  session: ProviderSession,
): Effect.Effect<ProviderSession, ProviderError> {
  return simklHttp<SimklTokenResponse>(deps, '/oauth2/token', {
    method: 'POST',
    body: {
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
      client_id: deps.clientId,
    },
  }).pipe(
    Effect.map((token) => toSession(token, session)),
    Effect.tapError((error) =>
      Effect.sync(() => {
        const stored = deps.tokens.get();
        if (stored != null && refusedGrant(error) && stored.refreshToken === session.refreshToken) {
          deps.tokens.set({ ...stored, reconnectNeeded: true });
        }
      }),
    ),
    Effect.mapError((error) => (refusedGrant(error) ? dead() : error)),
    Effect.flatMap((fresh) => {
      const stored = usableSimklSession(deps.tokens);
      if (stored?.accessToken !== session.accessToken || stored.refreshToken !== session.refreshToken) {
        return Effect.fail(dead());
      }
      deps.tokens.set(fresh);
      return Effect.succeed(fresh);
    }),
  );
}

interface InflightRefresh {
  refreshToken: ProviderSession['refreshToken'];
  promise: Promise<Result.Result<ProviderSession, ProviderError>>;
}

const inflightRefreshes = new WeakMap<TokenStore, InflightRefresh>();

function coalescedRefresh(
  deps: SimklDeps,
  usedSession: ProviderSession,
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.suspend(() => {
    const stored = usableSimklSession(deps.tokens);
    if (stored == null || stored.refreshToken !== usedSession.refreshToken) {
      return Effect.fail(dead());
    }
    if (stored.accessToken !== usedSession.accessToken) return Effect.succeed(stored);
    return Effect.promise(() => {
      let inflight = inflightRefreshes.get(deps.tokens);
      if (inflight == null || inflight.refreshToken !== stored.refreshToken) {
        const entry: InflightRefresh = {
          refreshToken: stored.refreshToken,
          promise: Effect.runPromise(Effect.result(refreshSession(deps, stored))).finally(() => {
            if (inflightRefreshes.get(deps.tokens) === entry) inflightRefreshes.delete(deps.tokens);
          }),
        };
        inflightRefreshes.set(deps.tokens, entry);
        inflight = entry;
      }
      return inflight.promise;
    }).pipe(Effect.flatMap(Effect.fromResult));
  });
}

const EXPIRY_SKEW_MS = 60_000;

/**
 * A user-token Simkl call. Refreshes an expired token first, and refreshes
 * then retries once on a 401. With no usable session it fails as "reconnect
 * Simkl" and sends nothing: V2 answers every tokenless request outside the
 * public catalog with 401 `user_token_required`.
 */
export function simklAuthedHttp<A>(
  deps: SimklDeps,
  path: string,
  { grant, ...options }: Omit<SimklHttpOptions, 'accessToken'> & {
    /** The refresh token of the grant this call must use. Another grant fails the call. */
    grant?: string;
  } = {},
): Effect.Effect<A, ProviderError> {
  const send = (session: ProviderSession) => Effect.suspend(() => {
    if (usableSimklSession(deps.tokens)?.refreshToken !== session.refreshToken) {
      return Effect.fail(dead());
    }
    return simklHttp<A>(deps, path, { ...options, accessToken: session.accessToken });
  });
  return Effect.gen(function* () {
    const session = usableSimklSession(deps.tokens);
    if (session == null || (grant != null && session.refreshToken !== grant)) return yield* dead();

    const now = yield* Clock.currentTimeMillis;
    const current =
      session.expiresAt != null && session.expiresAt - EXPIRY_SKEW_MS <= now
        ? yield* coalescedRefresh(deps, session)
        : session;
    return yield* send(current).pipe(
      Effect.catchTag('ProviderAuthError', () =>
        coalescedRefresh(deps, current).pipe(
          Effect.flatMap((fresh) => send(fresh)),
          Effect.catchTag('ProviderAuthError', () => Effect.fail(dead())),
        ),
      ),
    );
  });
}

/**
 * Ends the grant on Simkl. Revoking the refresh token revokes the whole
 * grant. Best effort: disconnect clears the local session either way.
 */
export function revokeSimklSession(
  deps: SimklDeps,
  session: ProviderSession,
): Effect.Effect<void, ProviderError> {
  if (session.refreshToken == null) return Effect.void;
  return simklHttp<unknown>(deps, '/oauth2/revoke', {
    method: 'POST',
    body: { client_id: deps.clientId, token: session.refreshToken },
  }).pipe(
    Effect.catchTag('ProviderDecodeError', () => Effect.void),
    Effect.asVoid,
  );
}
