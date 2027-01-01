import { listProviderFor } from '@/lib/providers/routing';
import { Provider } from '@/lib/providers/types';
import { useConnectedProviders } from '@/state/session';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';
import type { NormalizedMediaItem } from '@/types/media';

import type { ListSummary } from './list-summary';

export function listUsername(provider: ListSummary['provider']) {
  switch (provider) {
    case Provider.Letterboxd:
      return getLetterboxdUsername();
    case Provider.Serializd:
      return getSerializdUsername();
    case Provider.Hardcover:
      return '';
  }
}

export function useCanAddToList(item: NormalizedMediaItem): boolean {
  const provider = listProviderFor(item, useConnectedProviders());
  return provider != null && listUsername(provider) != null;
}
