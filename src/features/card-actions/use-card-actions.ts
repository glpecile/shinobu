import { useState } from 'react';

import type { CardCredit } from '@/features/card-actions/card-actions-sheet';
import { haptics } from '@/lib/haptics';
import { dismissKeyboardNow } from '@/lib/keyboard';
import type { NormalizedMediaItem } from '@/types/media';

export function useCardActions() {
  const [sheet, setSheet] = useState<{
    item: NormalizedMediaItem;
    credit: CardCredit | null;
    open: boolean;
  } | null>(null);

  function openActions(item: NormalizedMediaItem, credit?: CardCredit) {
    haptics.selection();
    dismissKeyboardNow();
    setSheet({ item, credit: credit ?? null, open: true });
  }

  return {
    openActions,
    sheetProps: {
      item: sheet?.item ?? null,
      credit: sheet?.credit ?? null,
      open: sheet?.open ?? false,
      onClose: () => setSheet((s) => s && { ...s, open: false }),
    },
  };
}
