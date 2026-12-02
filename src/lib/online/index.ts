import { onlineManager } from '@tanstack/react-query';
import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';
import { AppState } from 'react-native';

/**
 * Longer than `expo-network`'s Android `DELAY_MS` (250 ms) on `onAvailable`, so
 * a brief handoff or wake-up reconnect settles before the app flips offline and
 * shifts layout with `<OfflineBanner />`.
 */
const OFFLINE_DEBOUNCE_MS = 500;

/**
 * Tells TanStack Query when the device has no network, which React Native
 * cannot report on its own. Offline, reads pause and resume on reconnect, and
 * a log goes to the pending queue. Call once, before the first render.
 *
 * Only a missing network counts as offline. `isInternetReachable` also turns
 * false on a captive portal or a slow probe, and a wrong "offline" would pause
 * every read in the app.
 *
 * Background events are ignored and re-checked on foreground: Android fires
 * `ConnectivityManager.NetworkCallback.onLost` while a process is backgrounded
 * (Doze / background network restriction) and `expo-network` delays the
 * subsequent `onAvailable` by 250 ms, which otherwise mounts `<OfflineBanner />`
 * offscreen and snaps the feed back up on resume.
 */
export function watchConnectivity(): void {
  onlineManager.setEventListener((setOnline) => {
    let disposed = false;
    let epoch = 0;
    let offlineTimer: ReturnType<typeof setTimeout> | undefined;

    const clearOfflineTimer = () => {
      if (offlineTimer == null) return;
      clearTimeout(offlineTimer);
      offlineTimer = undefined;
    };

    const apply = (state: { isConnected?: boolean }, immediateOffline = false) => {
      if (disposed || AppState.currentState === 'background') return;
      if (state.isConnected !== false) {
        clearOfflineTimer();
        setOnline(true);
        return;
      }
      if (immediateOffline) {
        clearOfflineTimer();
        setOnline(false);
        return;
      }
      if (offlineTimer != null || !onlineManager.isOnline()) return;
      offlineTimer = setTimeout(() => {
        offlineTimer = undefined;
        if (!disposed && AppState.currentState !== 'background') setOnline(false);
      }, OFFLINE_DEBOUNCE_MS);
    };

    const probe = (immediateOffline: boolean) => {
      const seq = ++epoch;
      void getNetworkStateAsync().then(
        (state) => {
          if (seq === epoch) apply(state, immediateOffline);
        },
        () => {},
      );
    };

    probe(true);
    const network = addNetworkStateListener((state) => {
      if (AppState.currentState === 'background') return;
      epoch += 1;
      apply(state);
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        epoch += 1;
        clearOfflineTimer();
      } else if (next === 'active') {
        probe(false);
      }
    });

    return () => {
      disposed = true;
      clearOfflineTimer();
      network.remove();
      appState.remove();
    };
  });
}
