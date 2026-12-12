import { createMMKV } from 'react-native-mmkv';

import type { AuthFlow, AuthFlowStore } from '@/lib/providers/auth-flow';

/** One MMKV instance per provider, so a write never fires `onSessionChange` mid-OAuth. */
function createAuthFlowStore(id: string, key: string): AuthFlowStore {
  const storage = createMMKV({ id });
  return {
    get() {
      const raw = storage.getString(key);
      if (raw == null) return null;
      try {
        return JSON.parse(raw) as AuthFlow;
      } catch {
        storage.remove(key);
        return null;
      }
    },
    set(flow) {
      storage.set(key, JSON.stringify(flow));
    },
    clear() {
      storage.remove(key);
    },
  };
}

export const simklAuthFlow = createAuthFlowStore('simkl-auth-flow', 'simklAuthFlow');
export const hardcoverAuthFlow = createAuthFlowStore('hardcover-auth-flow', 'hardcoverAuthFlow');
