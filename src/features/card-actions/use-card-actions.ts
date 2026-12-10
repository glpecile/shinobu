import { useState } from 'react';

import type { CardCredit } from '@/features/card-actions/card-actions-sheet';
import { haptics } from '@/lib/haptics';
import { dismissKeyboardNow } from '@/lib/keyboard';
import type { MergedDiaryEntry, NormalizedMediaItem } from '@/types/media';

export function useCardActions() {
  const [sheet, setSheet] = useState<{
    item: NormalizedMediaItem;
    credit: CardCredit | null;
    diaryEntry: MergedDiaryEntry | null;
    open: boolean;
  } | null>(null);

  /** A diary row passes its log for "Edit log". */
  function openActions(
    item: NormalizedMediaItem,
    credit?: CardCredit,
    diaryEntry?: MergedDiaryEntry,
  ) {
    haptics.selection();
    dismissKeyboardNow();
    setSheet({ item, credit: credit ?? null, diaryEntry: diaryEntry ?? null, open: true });
  }

  return {
    openActions,
    sheetProps: {
      item: sheet?.item ?? null,
      credit: sheet?.credit ?? null,
      diaryEntry: sheet?.diaryEntry ?? null,
      open: sheet?.open ?? false,
      onClose: () => setSheet((s) => s && { ...s, open: false }),
    },
  };
}
