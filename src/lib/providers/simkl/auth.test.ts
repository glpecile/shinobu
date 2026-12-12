import { beforeEach, describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { AuthFlow, AuthFlowStore } from '@/lib/providers/auth-flow';
import type { ProviderSession } from '@/types/session';

let flow: AuthFlow | null = null;
const flows: AuthFlowStore = {
  get: () => flow,
  set: (next) => {
    flow = next;
  },
  clear: () => {
    flow = null;
  },
};

const { exchangeSimklCode } = await import('./auth');
const { beginSimklAuthFlow, buildSimklAuthorizeUrl } = await import('./authorize');
const { deriveCodeChallenge } = await import('@/lib/providers/pkce');
type SimklDeps = import('./deps').SimklDeps;

interface RecordedCall {
  url: URL;
  init?: RequestInit;
}

function makeDeps(handler: (url: string, init?: RequestInit) => Response): {
  deps: SimklDeps;
  calls: RecordedCall[];
  sessions: ProviderSession[];
} {
  const calls: RecordedCall[] = [];
  const sessions: ProviderSession[] = [];
  const deps: SimklDeps = {
    clientId: 'cid-1',
    fetch: async (input, init) => {
      calls.push({ url: new URL(String(input)), init });
      return handler(String(input), init);
    },
    tokens: {
      get: () => null,
      set: (session) => {
        sessions.push(session);
      },
      clear: () => {},
    },
  };
  return { deps, calls, sessions };
}

beforeEach(() => flows.clear());

const exchange = (deps: SimklDeps, state = 'state-1') =>
  exchangeSimklCode(deps, flows, { code: 'code-1', state, redirectUri: 'shinobu://redirect' });

describe('Simkl authorize URL', () => {
  test('carries challenge + S256 + state + redirect, and begin persists the verifier + state it embeds', async () => {
    const url = new URL(
      buildSimklAuthorizeUrl({
        clientId: 'cid-1',
        redirectUri: 'shinobu://redirect',
        codeChallenge: 'chal-1',
        state: 'state-1',
      }),
    );
    expect(url.origin).toBe('https://simkl.com');
    expect(url.pathname).toBe('/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe('media:read media:write');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('cid-1');
    expect(url.searchParams.get('redirect_uri')).toBe('shinobu://redirect');
    expect(url.searchParams.get('code_challenge')).toBe('chal-1');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('app-name')).toBe('shinobu');
    expect(url.searchParams.get('app-version')).not.toBeNull();

    const begun = new URL(
      await beginSimklAuthFlow(flows, { clientId: 'cid-1', redirectUri: 'shinobu://redirect' }),
    );
    const flow = flows.get();
    expect(flow).not.toBeNull();
    expect(begun.searchParams.get('state')).toBe(flow!.state);
    expect(begun.searchParams.get('code_challenge')).toBe(
      await deriveCodeChallenge(flow!.verifier),
    );
  });
});

describe('exchangeSimklCode', () => {
  const token = {
    access_token: 'tok-1',
    token_type: 'Bearer',
    scope: 'media:read media:write',
    expires_in: 604800,
    refresh_token: 'rt-1',
  };

  test('POSTs code_verifier and never any secret field, and stores the session', async () => {
    flows.set({ verifier: 'ver-1', state: 'state-1' });
    const { deps, calls, sessions } = makeDeps(() => Response.json(token));

    const session = await Effect.runPromise(exchange(deps));

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url.pathname).toBe('/oauth2/token');
    expect(url.searchParams.get('client_id')).toBe('cid-1');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      code_verifier: 'ver-1',
      client_id: 'cid-1',
      redirect_uri: 'shinobu://redirect',
    });
    expect(Object.keys(body)).not.toContain('client_secret');
    expect(session.accessToken).toBe('tok-1');
    expect(session.refreshToken).toBe('rt-1');
    expect(sessions).toEqual([session]);
    expect(flows.get()).toBeNull();

    flows.set({ verifier: 'ver-1', state: 'state-1' });
    const bare = makeDeps(() => Response.json({ access_token: 'tok-2', token_type: 'bearer' }));
    await Effect.runPromise(exchange(bare.deps));
    expect(bare.sessions[0]).toEqual({ accessToken: 'tok-2' });
  });

  test('a mismatched state or missing flow never POSTs, and a failed exchange clears the flow', async () => {
    flows.set({ verifier: 'ver-1', state: 'state-1' });
    const mismatched = makeDeps(() => Response.json(token));
    const mismatchError = await Effect.runPromise(
      Effect.flip(exchange(mismatched.deps, 'state-evil')),
    );
    expect(mismatchError._tag).toBe('ProviderAuthError');
    expect(mismatched.calls).toHaveLength(0);
    expect(mismatched.sessions).toHaveLength(0);

    flows.clear();
    const missing = makeDeps(() => Response.json(token));
    const missingError = await Effect.runPromise(Effect.flip(exchange(missing.deps)));
    expect(missingError._tag).toBe('ProviderAuthError');
    expect(missing.calls).toHaveLength(0);

    flows.set({ verifier: 'ver-1', state: 'state-1' });
    const failed = makeDeps(() => new Response(null, { status: 503 }));
    const failedError = await Effect.runPromise(Effect.flip(exchange(failed.deps)));
    expect(failedError._tag).toBe('ProviderNetworkError');
    expect(flows.get()).toBeNull();
    expect(failed.sessions).toHaveLength(0);
  });
});
