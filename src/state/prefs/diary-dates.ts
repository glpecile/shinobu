import { useSyncExternalStore } from 'react';

import type { NormalizedDiaryEntry } from '@/types/media';

import { isServer, prefsStorage } from './storage';

/**
 * Dates the user gave a log that its provider cannot change, such as an
 * AniList episode: `diaryDate.<log id>` → ISO instant. The diary reads the log
 * on this date, on this device only.
 */
const KEY_PREFIX = 'diaryDate.';

export function setDiaryDate(logId: string, watchedAt: string): void {
  prefsStorage.set(`${KEY_PREFIX}${logId}`, watchedAt);
}

let cache: ReadonlyMap<string, string> | null = null;
const EMPTY: ReadonlyMap<string, string> = new Map();

function snapshot(): ReadonlyMap<string, string> {
  if (isServer()) return EMPTY;
  cache ??= new Map(
    prefsStorage
      .getAllKeys()
      .filter((key) => key.startsWith(KEY_PREFIX))
      .flatMap((key) => {
        const value = prefsStorage.getString(key);
        return value == null ? [] : [[key.slice(KEY_PREFIX.length), value] as const];
      }),
  );
  return cache;
}

function subscribe(onStoreChange: () => void): () => void {
  const subscription = prefsStorage.addOnValueChangedListener((key) => {
    if (!key.startsWith(KEY_PREFIX)) return;
    cache = null;
    onStoreChange();
  });
  return () => subscription.remove();
}

export function useDiaryDates(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

export function withDiaryDates(
  entries: NormalizedDiaryEntry[],
  dates: ReadonlyMap<string, string>,
): NormalizedDiaryEntry[] {
  return entries.map((entry) => {
    const watchedAt = dates.get(entry.id);
    return watchedAt == null ? entry : { ...entry, watchedAt, dateOnly: false };
  });
}
