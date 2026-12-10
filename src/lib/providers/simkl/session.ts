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
  /** Simkl repeats the refresh token on a refresh grant; keep the old one if it does not. */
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

/** 401 `invalid_client` or 400 `invalid_grant`: the refresh token is dead. */
function refusedGrant(error: ProviderError): boolean {
  return (
    error._tag === 'ProviderAuthError' ||
    (error._tag === 'ProviderNetworkError' && error.status === 400)
  );
}

/**
 * Refresh-token grant. A refusal keeps the session stored and marks it for
 * reconnect, so the trackers screen can offer it. Network blips and rate
 * limits pass through and keep the session usable.
 */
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
    Effect.tap((fresh) => Effect.sync(() => deps.tokens.set(fresh))),
    Effect.tapError((error) =>
      Effect.sync(() => {
        const stored = deps.tokens.get();
        if (stored != null && refusedGrant(error) && stored.refreshToken === session.refreshToken) {
          deps.tokens.set({ ...stored, reconnectNeeded: true });
        }
      }),
    ),
    Effect.mapError((error) => (refusedGrant(error) ? dead() : error)),
  );
}

const inflightRefreshes = new WeakMap<
  TokenStore,
  Promise<Result.Result<ProviderSession, ProviderError>>
>();

/**
 * One refresh per token store at a time: every request that finds the token
 * expired waits for the same grant. A token that changed since `usedToken`
 * was read is already fresh. Bridged through a Promise because each query
 * runs in its own `Effect.runPromise` fiber.
 */
function coalescedRefresh(
  deps: SimklDeps,
  usedToken: string,
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.promise(() => {
    let inflight = inflightRefreshes.get(deps.tokens);
    if (inflight == null) {
      const stored = usableSimklSession(deps.tokens);
      const refresh =
        stored == null
          ? Effect.fail(dead())
          : stored.accessToken !== usedToken
            ? Effect.succeed(stored)
            : refreshSession(deps, stored);
      inflight = Effect.runPromise(Effect.result(refresh)).finally(() =>
        inflightRefreshes.delete(deps.tokens),
      );
      inflightRefreshes.set(deps.tokens, inflight);
    }
    return inflight;
  }).pipe(Effect.flatMap(Effect.fromResult));
}

/** Refresh this long before expiry, so a request never leaves with a token about to die. */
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
  options: Omit<SimklHttpOptions, 'accessToken'> = {},
): Effect.Effect<A, ProviderError> {
  const send = (accessToken: string) => simklHttp<A>(deps, path, { ...options, accessToken });
  return Effect.gen(function* () {
    const session = usableSimklSession(deps.tokens);
    if (session == null) return yield* dead();

    const now = yield* Clock.currentTimeMillis;
    const current =
      session.expiresAt != null && session.expiresAt - EXPIRY_SKEW_MS <= now
        ? yield* coalescedRefresh(deps, session.accessToken)
        : session;
    return yield* send(current.accessToken).pipe(
      Effect.catchTag('ProviderAuthError', () =>
        coalescedRefresh(deps, current.accessToken).pipe(
          Effect.flatMap((fresh) => send(fresh.accessToken)),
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
    // Simkl answers 200 with an empty body.
    Effect.catchTag('ProviderDecodeError', () => Effect.void),
    Effect.asVoid,
  );
}
