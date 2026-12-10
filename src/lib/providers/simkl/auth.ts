import * as Effect from 'effect/Effect';
import { ProviderAuthError, type ProviderError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { ProviderSession } from '@/types/session';
import { clearSimklAuthFlow, getSimklAuthFlow } from './auth-flow';
import type { SimklDeps } from './deps';
import { simklHttp } from './http';
import { toSession, type SimklTokenResponse } from './session';

export { clearSimklAuthFlow, getSimklAuthFlow, saveSimklAuthFlow } from './auth-flow';

const provider = Provider.Simkl;

/**
 * Authorization-code exchange, PKCE-style: `code_verifier` instead of a client
 * secret. The returned `state` must match the one persisted by
 * `beginSimklAuthFlow`; on mismatch (or no flow in flight) the code is
 * untrusted and is never POSTed. The stored verifier/state are cleared once
 * the exchange settles, so a stale flow can never be replayed.
 */
export function exchangeSimklCode(
  deps: SimklDeps,
  params: { code: string; state: string; redirectUri: string },
): Effect.Effect<ProviderSession, ProviderError> {
  return Effect.gen(function* () {
    const flow = getSimklAuthFlow();
    if (flow == null || flow.state !== params.state) {
      return yield* new ProviderAuthError({ provider, refreshFailed: false });
    }

    const token = yield* simklHttp<SimklTokenResponse>(deps, '/oauth2/token', {
      method: 'POST',
      body: {
        grant_type: 'authorization_code',
        code: params.code,
        code_verifier: flow.verifier,
        client_id: deps.clientId,
        redirect_uri: params.redirectUri,
      },
    });

    const session = toSession(token);
    deps.tokens.set(session);
    return session;
  }).pipe(Effect.ensuring(Effect.sync(() => clearSimklAuthFlow())));
}
