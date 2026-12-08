import { useState } from 'react';

import type { LegendListRef, ListProps } from '@/components/List';

type ItemIds<Row> = (row: Row) => readonly string[];

/** The first title showing below the pinned head, undefined at the top, or `previous` while the list is still placing itself. */
function topItemId<Row>(
  list: LegendListRef,
  itemIds: ItemIds<Row>,
  headHeight: number,
  previous: string | undefined,
) {
  const { data, end, isAtStart, positionAtIndex, positionByKey, sizeAtIndex, start } =
    list.getState();
  const anchor = list.anchorVisibleContent({ hold: false });
  if (anchor == null) return previous;
  if (isAtStart) return undefined;
  const top = (positionByKey(anchor.key) ?? 0) + anchor.offset + headHeight;
  const visible = (data as readonly Row[])
    .slice(start, end + 1)
    .map((row, offset) => ({
      ids: itemIds(row),
      at: positionAtIndex(start + offset),
      size: sizeAtIndex(start + offset),
    }))
    .filter(({ ids, at, size }) => ids.length > 0 && at + size / 2 > top);
  const ids = visible.filter(({ at }) => at === visible[0].at).flatMap((row) => row.ids);
  return ids.find((id) => id === previous) ?? ids[0];
}

/**
 * Reopens a list on the title it showed first when a new `layout` remounts it.
 * A row with no item ids is a section head, pinned over the rows below it.
 */
export function useListStart<Row>(
  layout: string,
  rows: readonly Row[],
  itemIds: ItemIds<Row>,
  headHeight = 0,
): Pick<ListProps<Row>, 'initialScrollIndex' | 'ref'> {
  const [list, setList] = useState<LegendListRef | null>(null);
  const [start, setStart] = useState<{ layout: string; id?: string | undefined }>({ layout });
  const pinned = rows.length > 0 && itemIds(rows[0]).length === 0 ? headHeight : 0;
  if (start.layout !== layout) {
    setStart({
      layout,
      id: list == null ? undefined : topItemId(list, itemIds, pinned, start.id),
    });
  }
  const { id } = start;
  const index = id == null ? -1 : rows.findIndex((row) => itemIds(row).includes(id));
  return {
    ref: setList,
    ...(index >= 0 ? { initialScrollIndex: { index, viewOffset: pinned } } : {}),
  };
}
