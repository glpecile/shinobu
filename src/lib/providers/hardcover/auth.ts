import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import type * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

import type { AuthFlowStore } from '@/lib/providers/auth-flow';
import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  type ProviderError,
} from '@/lib/providers/errors';
import { optionalNullable } from '@/lib/providers/schema';
import type { TokenStore } from '@/lib/providers/token-store';
import { Provider } from '@/lib/providers/types';
import type { ProviderSession } from '@/types/session';
import {
  HARDCOVER_ISSUER,
  HARDCOVER_REVOKE_URL,
  HARDCOVER_SCOPES,
  HARDCOVER_TOKEN_URL,
} from './config';
import type { HardcoverDeps } from './deps';

const provider = Provider.Hardcover;

/**
 * How long refreshes stay off after the token endpoint answers 429 without a
 * readable `Retry-After`. That is every 429 on a deployed web origin, where
 * the endpoint exposes no response headers.
 */
const REFRESH_BACKOFF_MS = 60_000;

const tokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: optionalNullable(Schema.String),
  /** Seconds. */
  expires_in: optionalNullable(Schema.Number),
  /**
   * Space separated. Optional when it equals the requested scope (RFC 6749
   * 5.1). Unknown, so an unexpected shape never fails a connect.
   */
  scope: optionalNullable(Schema.Unknown),
});
const oauthError = Schema.Struct({ error: optionalNullable(Schema.String) });

/**
 * Single-use OAuth grants never retry. An unanswered request may already have spent the
 * credential.
 */
function oauthPost(
  deps: HardcoverDeps,
  url: string,
  body: Record<string, string>,
): Effect.Effect<Response, ProviderError> {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        deps.fetch(url, {
          signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(body).toString(),
        }),
      catch: (cause) => new ProviderNetworkError({ provider, cause, retryable: false }),
    });
    if (response.ok) return response;

    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      return yield* new ProviderRateLimitError({
        provider,
        retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : REFRESH_BACKOFF_MS,
      });
    }
    const error = yield* Effect.tryPromise(() => response.json()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(oauthError)),
      Effect.map((decoded) => decoded.error),
      Effect.orElseSucceed(() => undefined),
    );
    // The server refused this code or refresh token for good.
    if (error === 'invalid_grant') {
      return yield* new ProviderAuthError({ provider, refreshFailed: false });
    }
    return yield* new ProviderNetworkError({
      provider,
      status: response.status,
      retryable: false,
      cause: new Error(
        `Hardcover responded ${response.status}${error != null ? ` (${error})` : ''}`,
      ),
    });
  });
}

/** `assumedScopes` is what the session holds when the response names no `scope`. */
function tokenGrant(
  deps: HardcoverDeps,
  body: Record<string, string>,
  assumedScopes: readonly string[] | undefined,
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.gen(function* () {
    const response = yield* oauthPost(deps, HARDCOVER_TOKEN_URL, body);
    const json = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: () => new ProviderDecodeError({ provider, detail: 'non-JSON token response' }),
    });
    const token = yield* Schema.decodeUnknownEffect(tokenResponse)(json).pipe(
      Effect.mapError(
        (error) =>
          new ProviderDecodeError({ provider, detail: `invalid token response: ${error.message}` }),
      ),
    );
    const now = yield* Clock.currentTimeMillis;
    const granted = Array.isArray(token.scope) ? token.scope.join(' ') : token.scope;
    const scopes =
      typeof granted === 'string' ? granted.split(/[\s,]+/).filter(Boolean) : assumedScopes;
    return {
      accessToken: token.access_token,
      ...(token.refresh_token != null ? { refreshToken: token.refresh_token } : {}),
      ...(token.expires_in != null ? { expiresAt: now + token.expires_in * 1000 } : {}),
      ...(scopes != null ? { scopes: [...scopes] } : {}),
    };
  });
}

/**
 * Authorization-code exchange. `state` must match the pending flow and `iss`
 * must name Hardcover (RFC 9207) before the code is sent anywhere. The stored
 * verifier and state are cleared when the exchange settles, so a stale flow
 * cannot validate a later code. Persists the session on success.
 */
export function exchangeHardcoverCode(
  deps: HardcoverDeps,
  flows: AuthFlowStore,
  params: { code: string; state: string; iss: string | null; redirectUri: string },
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.gen(function* () {
    const flow = flows.get();
    if (flow == null || flow.state !== params.state || params.iss !== HARDCOVER_ISSUER) {
      return yield* new ProviderAuthError({ provider, refreshFailed: false });
    }
    return yield* tokenGrant(
      deps,
      {
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: params.redirectUri,
        client_id: deps.clientId,
        code_verifier: flow.verifier,
      },
      HARDCOVER_SCOPES,
    );
  }).pipe(
    Effect.tap((session) => Effect.sync(() => deps.tokens.set(session))),
    Effect.ensuring(Effect.sync(() => flows.clear())),
  );
}

const refreshCooldowns = new WeakMap<TokenStore, number>();

/**
 * Hardcover rotates refresh tokens and revokes the chain on replay. A rate limit holds the
 * grant until cooldown. Refusal or unknown outcome keeps the session stored and marks it for
 * reconnect. A session that changed while the grant ran is left alone.
 */
function refreshSession(deps: HardcoverDeps): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.gen(function* () {
    const dead = new ProviderAuthError({ provider, refreshFailed: true });
    const session = deps.tokens.get();
    if (session == null || session.reconnectNeeded === true) return yield* dead;
    const unchanged = () => deps.tokens.get()?.refreshToken === session.refreshToken;
    const markDead = () => {
      if (unchanged()) deps.tokens.set({ ...session, reconnectNeeded: true });
    };
    if (session.refreshToken == null) {
      markDead();
      return yield* dead;
    }

    const now = yield* Clock.currentTimeMillis;
    const remaining = (refreshCooldowns.get(deps.tokens) ?? 0) - now;
    if (remaining > 0) {
      return yield* new ProviderRateLimitError({ provider, retryAfterMs: remaining });
    }

    const fresh = yield* tokenGrant(
      deps,
      {
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken,
        client_id: deps.clientId,
      },
      // A refresh grants nothing new: a session from before lists stays without them.
      session.scopes,
    ).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error._tag === 'ProviderRateLimitError') {
            refreshCooldowns.set(deps.tokens, now + (error.retryAfterMs ?? REFRESH_BACKOFF_MS));
          } else {
            markDead();
          }
        }),
      ),
      Effect.catchTag('ProviderAuthError', () => Effect.fail(dead)),
    );
    if (!unchanged()) return yield* dead;
    deps.tokens.set(fresh);
    return fresh;
  });
}

const inflightRefreshes = new WeakMap<
  TokenStore,
  Promise<Result.Result<ProviderSession, ProviderError>>
>();

/**
 * Coalesce refreshes per token store and take the web lock across tabs. Recheck the stored
 * token after acquiring it. A detached fiber keeps caller cancellation from aborting an
 * in-flight grant.
 */
export function coalescedRefreshSession(
  deps: HardcoverDeps,
  usedAccessToken: string,
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.promise(() => {
    let inflight = inflightRefreshes.get(deps.tokens);
    if (inflight == null) {
      inflight = deps
        .refreshLock(() => {
          const stored = deps.tokens.get();
          const rotated =
            stored != null &&
            stored.reconnectNeeded !== true &&
            stored.accessToken !== usedAccessToken;
          return Effect.runPromise(
            Effect.result(rotated ? Effect.succeed(stored) : refreshSession(deps)),
          );
        })
        .finally(() => inflightRefreshes.delete(deps.tokens));
      inflightRefreshes.set(deps.tokens, inflight);
    }
    return inflight;
  }).pipe(Effect.flatMap(Effect.fromResult));
}

/**
 * Ends this session on Hardcover, which lists each app's sessions to the
 * member. Sends the refresh token when there is one, so the session cannot be
 * reactivated. Best effort: disconnect clears the local session either way.
 */
export function revokeHardcoverSession(
  deps: HardcoverDeps,
  session: ProviderSession,
): Effect.Effect<void, ProviderError> {
  return oauthPost(deps, HARDCOVER_REVOKE_URL, {
    token: session.refreshToken ?? session.accessToken,
    token_type_hint: session.refreshToken != null ? 'refresh_token' : 'access_token',
    client_id: deps.clientId,
  }).pipe(Effect.asVoid);
}
