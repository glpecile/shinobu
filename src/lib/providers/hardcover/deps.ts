import type { HttpFetch } from '@/lib/http/types';
import type { RefreshLock, TokenStore } from '@/lib/providers/token-store';

/**
 * Every Hardcover effect takes this first, like `SimklDeps`: tests pass
 * fakes and `state/queries/hardcover.ts` wires the real modules once.
 */
export interface HardcoverDeps {
  fetch: HttpFetch;
  tokens: TokenStore;
  clientId: string;
  /** Hardcover revokes the whole token chain when a spent refresh token is replayed. */
  refreshLock: RefreshLock;
}
