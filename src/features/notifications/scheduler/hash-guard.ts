import { prefsStorage } from '@/state/prefs/storage';

const HASH_KEY = 'notifications.scheduleHash';

export function isCurrentHash(hash: string): boolean {
  return prefsStorage.getString(HASH_KEY) === hash;
}

export function storeHash(hash: string): void {
  prefsStorage.set(HASH_KEY, hash);
}

export function clearStoredHash(): void {
  prefsStorage.remove(HASH_KEY);
}
