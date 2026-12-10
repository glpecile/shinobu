import { describe, expect, test } from 'bun:test';

import { PROVIDERS } from '@/lib/providers/registry';
import type { ProviderId } from '@/lib/providers/types';

import { shouldAutoCloseSheet, splitProviders } from './provider-connections';

const REGISTRY_ORDER = Object.keys(PROVIDERS) as ProviderId[];

describe('splitProviders', () => {
  test('both halves follow registry order, not connection order', () => {
    const split = splitProviders(['anilist', 'trakt']);
    expect(split.connected).toEqual(
      REGISTRY_ORDER.filter((id) => id === 'trakt' || id === 'anilist'),
    );
    expect(split.disconnected).toEqual(
      REGISTRY_ORDER.filter((id) => id !== 'trakt' && id !== 'anilist'),
    );
  });
});

describe('shouldAutoCloseSheet', () => {
  const sheet = { id: 'serializd' as ProviderId, openedConnected: false, openedStale: false, open: true };

  test('closes once the provider it was opened to connect is connected', () => {
    expect(shouldAutoCloseSheet(sheet, ['serializd'])).toBe(true);
  });

  test('stays open while that provider is still disconnected', () => {
    expect(shouldAutoCloseSheet(sheet, ['trakt'])).toBe(false);
  });

  test('a sheet opened on an already-connected provider never self-closes', () => {
    expect(shouldAutoCloseSheet({ ...sheet, openedConnected: true }, ['serializd'])).toBe(false);
  });

  test('a closed sheet is left alone', () => {
    expect(shouldAutoCloseSheet({ ...sheet, open: false }, ['serializd'])).toBe(false);
  });

  test('no provider, nothing to close', () => {
    expect(shouldAutoCloseSheet(null, ['serializd'])).toBe(false);
  });
});
