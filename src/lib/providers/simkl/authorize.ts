import type { AuthFlowStore } from '@/lib/providers/auth-flow';
import { createPkcePair, randomUnreserved } from '@/lib/providers/pkce';
import { SIMKL_AUTHORIZE_URL, SIMKL_SCOPE, simklStandardParams } from './config';

const STATE_LENGTH = 32;

/**
 * `https://simkl.com/oauth2/authorize?response_type=code&…` with the S256 PKCE
 * challenge, a CSRF `state` and the write scope. Public clients use
 * `code_verifier` + `code_challenge`, never a secret.
 */
export function buildSimklAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL(SIMKL_AUTHORIZE_URL);
  for (const [key, value] of Object.entries(simklStandardParams(params.clientId))) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  url.searchParams.set('scope', SIMKL_SCOPE);
  return url.toString();
}

/**
 * One call for the connect button (U5): generates the PKCE pair and a random
 * `state`, persists both for the return leg, and hands back the URL to open.
 */
export async function beginSimklAuthFlow(
  flows: AuthFlowStore,
  params: { clientId: string; redirectUri: string },
): Promise<string> {
  const { verifier, challenge } = await createPkcePair();
  const state = randomUnreserved(STATE_LENGTH);
  flows.set({ verifier, state });
  return buildSimklAuthorizeUrl({
    clientId: params.clientId,
    redirectUri: params.redirectUri,
    codeChallenge: challenge,
    state,
  });
}
