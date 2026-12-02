import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';

type NetworkState = { isConnected?: boolean };
type AppStateStatus = 'active' | 'background' | 'inactive' | 'unknown';

let currentAppState: AppStateStatus = 'active';
let networkListener: ((state: NetworkState) => void) | null = null;
let appStateListener: ((state: AppStateStatus) => void) | null = null;
let nextProbe: () => Promise<NetworkState> = async () => ({ isConnected: true });

mock.module('expo-network', () => ({
  getNetworkStateAsync: () => nextProbe(),
  addNetworkStateListener: (listener: (state: NetworkState) => void) => {
    networkListener = listener;
    return {
      remove: () => {
        if (networkListener === listener) networkListener = null;
      },
    };
  },
}));

mock.module('react-native', () => ({
  AppState: {
    get currentState() {
      return currentAppState;
    },
    addEventListener: (_event: string, listener: (state: AppStateStatus) => void) => {
      appStateListener = listener;
      return {
        remove: () => {
          if (appStateListener === listener) appStateListener = null;
        },
      };
    },
  },
}));

const { watchConnectivity } = await import('./index');

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function setAppState(next: AppStateStatus) {
  currentAppState = next;
  appStateListener?.(next);
}

describe('watchConnectivity', () => {
  beforeEach(() => {
    currentAppState = 'active';
    networkListener = null;
    appStateListener = null;
    nextProbe = async () => ({ isConnected: true });
    onlineManager.setOnline(true);
    jest.useFakeTimers();
  });

  afterEach(() => {
    onlineManager.setEventListener(() => () => {});
    onlineManager.setOnline(true);
    jest.useRealTimers();
  });

  test('ignores background onLost and keeps online state across resume when connected', async () => {
    const transitions: boolean[] = [];
    const unsubscribe = onlineManager.subscribe((online) => transitions.push(online));
    try {
      watchConnectivity();
      await flush();

      setAppState('background');
      networkListener?.({ isConnected: false });
      jest.advanceTimersByTime(500);
      expect(onlineManager.isOnline()).toBe(true);

      nextProbe = async () => ({ isConnected: true });
      setAppState('active');
      await flush();
      jest.advanceTimersByTime(500);

      expect(onlineManager.isOnline()).toBe(true);
      expect(transitions).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  test('absorbs a brief foreground disconnect and flips offline only when it persists', async () => {
    watchConnectivity();
    await flush();

    networkListener?.({ isConnected: false });
    jest.advanceTimersByTime(499);
    expect(onlineManager.isOnline()).toBe(true);
    networkListener?.({ isConnected: true });
    jest.advanceTimersByTime(1);
    expect(onlineManager.isOnline()).toBe(true);

    networkListener?.({ isConnected: false });
    jest.advanceTimersByTime(499);
    expect(onlineManager.isOnline()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(onlineManager.isOnline()).toBe(false);

    networkListener?.({ isConnected: true });
    expect(onlineManager.isOnline()).toBe(true);
  });

  test('reports an offline cold start immediately and re-syncs online on foreground resume', async () => {
    nextProbe = async () => ({ isConnected: false });
    watchConnectivity();
    await flush();
    expect(onlineManager.isOnline()).toBe(false);

    setAppState('background');
    networkListener?.({ isConnected: true });
    expect(onlineManager.isOnline()).toBe(false);

    nextProbe = async () => ({ isConnected: true });
    setAppState('active');
    await flush();
    expect(onlineManager.isOnline()).toBe(true);
  });

  test('ignores a stale resume probe that resolves after a newer online event', async () => {
    watchConnectivity();
    await flush();

    let resolveProbe!: (state: NetworkState) => void;
    nextProbe = () =>
      new Promise<NetworkState>((resolve) => {
        resolveProbe = resolve;
      });

    setAppState('background');
    setAppState('active');
    networkListener?.({ isConnected: true });
    resolveProbe({ isConnected: false });
    await flush();
    jest.advanceTimersByTime(500);

    expect(onlineManager.isOnline()).toBe(true);
  });
});
