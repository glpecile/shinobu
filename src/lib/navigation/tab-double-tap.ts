import { useEffect, useSyncExternalStore } from 'react';

/** Detect a second press on the same tab so the caller can refresh it. */

/**
 * Tab double-press window in ms, wider than a platform gesture to allow a deliberate second
 * press.
 */
export const TAB_DOUBLE_TAP_MS = 600;

const listeners = new Set<(tab: string) => void>();
const lastPressAt = new Map<string, number>();

/**
 * Call from a trigger's `tabPress`. Detection lives here, not per screen, so
 * every tab shares one window and one definition of "double".
 */
export function emitTabPress(tab: string, now: number = Date.now()): void {
  const previous = lastPressAt.get(tab);
  lastPressAt.set(tab, now);
  if (previous == null || now - previous >= TAB_DOUBLE_TAP_MS) return;
  // A triple tap is one double tap, not two overlapping ones — the third press
  // starts a fresh pair rather than firing a second refresh on top of the
  // in-flight one.
  lastPressAt.delete(tab);
  emitTabReselect(tab);
}

/** Web nav calls this on a press of the active tab. */
export function emitTabReselect(tab: string): void {
  for (const listener of listeners) listener(tab);
}

const refreshingTabs = new Set<string>();
const refreshingListeners = new Set<() => void>();

function notifyRefreshing(): void {
  for (const listener of refreshingListeners) listener();
}

/** Runs one refresh of `tab` at a time; a second call while it runs does nothing. Never rejects. */
export async function runTabRefresh(tab: string, refresh: () => Promise<unknown>): Promise<void> {
  if (refreshingTabs.has(tab)) return;
  refreshingTabs.add(tab);
  notifyRefreshing();
  await Promise.resolve()
    .then(refresh)
    .catch(() => undefined);
  refreshingTabs.delete(tab);
  notifyRefreshing();
}

export function isTabRefreshing(tab: string): boolean {
  return refreshingTabs.has(tab);
}

function subscribeRefreshing(onChange: () => void): () => void {
  refreshingListeners.add(onChange);
  return () => {
    refreshingListeners.delete(onChange);
  };
}

/** True while a reselect refresh of `tab` runs. */
export function useTabRefreshing(tab: string): boolean {
  return useSyncExternalStore(
    subscribeRefreshing,
    () => isTabRefreshing(tab),
    () => false,
  );
}

/**
 * Registers `onDoubleTap` for every tab; returns an unsubscribe. The plain
 * function is what makes the window above testable without React —
 * `useTabDoubleTap` is the only caller in the app.
 */
export function onTabDoubleTap(onDoubleTap: (tab: string) => void): () => void {
  listeners.add(onDoubleTap);
  return () => {
    listeners.delete(onDoubleTap);
  };
}

export function useTabDoubleTap(tab: string | undefined, onDoubleTap: () => void): void {
  useEffect(() => {
    if (tab == null) return;
    return onTabDoubleTap((pressed) => {
      if (pressed === tab) onDoubleTap();
    });
  }, [tab, onDoubleTap]);
}
