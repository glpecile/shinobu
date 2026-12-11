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
  const sheet = {
    id: 'serializd' as ProviderId,
    openedConnected: false,
    openedStale: false,
    open: true,
  };

  test('closes only an open sheet once the provider it was opened to connect connects', () => {
    expect(shouldAutoCloseSheet(sheet, ['serializd'])).toBe(true);
    expect(shouldAutoCloseSheet(sheet, ['trakt'])).toBe(false);
    expect(shouldAutoCloseSheet({ ...sheet, openedConnected: true }, ['serializd'])).toBe(false);
    expect(shouldAutoCloseSheet({ ...sheet, open: false }, ['serializd'])).toBe(false);
    expect(shouldAutoCloseSheet(null, ['serializd'])).toBe(false);
  });
});
