import type { ProviderSession } from '@/types/session';

/**
 * Read/write access to one provider's persisted session. `state/session/`
 * provides the MMKV-backed implementation; tests inject an in-memory fake.
 * Defined in lib/providers (not imported from state/) so the dependency arrow
 * stays state → lib/providers, never the reverse.
 */
export interface TokenStore {
  get(): ProviderSession | null;
  set(session: ProviderSession): void;
  clear(): void;
}

/**
 * Runs one token refresh while holding a lock shared by every tab of this
 * browser (Web Locks), so two tabs never spend the same single-use refresh
 * token. Native has one process and runs `run` directly.
 */
export type RefreshLock = <A>(run: () => Promise<A>) => Promise<A>;
