import { PROVIDERS } from '@/lib/providers/registry';
import type { ProviderId } from '@/lib/providers/types';

export interface ProviderSplit {
  connected: ProviderId[];
  disconnected: ProviderId[];
}

export function splitProviders(connectedIds: readonly ProviderId[]): ProviderSplit {
  const split: ProviderSplit = { connected: [], disconnected: [] };
  for (const id of Object.keys(PROVIDERS) as ProviderId[]) {
    if (connectedIds.includes(id)) split.connected.push(id);
    else split.disconnected.push(id);
  }
  return split;
}

export interface ProviderSheetState {
  id: ProviderId;
  openedConnected: boolean;
  openedStale: boolean;
  open: boolean;
}

export function shouldAutoCloseSheet(
  sheet: ProviderSheetState | null,
  connectedIds: readonly ProviderId[],
): boolean {
  if (sheet == null || !sheet.open || sheet.openedConnected) return false;
  return connectedIds.includes(sheet.id);
}
