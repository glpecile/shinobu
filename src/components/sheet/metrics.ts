export interface SheetScrollMetrics {
  /**
   * Explicit height for the scroller — `undefined` only until the content has
   * been measured once. A `ScrollView` has no intrinsic height (it always
   * answers "as much as you have"), so without this the sheet's native
   * `'content'` detent would pin every sheet to the cap.
   */
  height: number | undefined;
  /**
   * False while the content fits. Not just an optimisation: an enabled scroller
   * swallows the drag that would otherwise move the sheet itself, so a short
   * sheet would stop being draggable-to-dismiss.
   */
  scrollEnabled: boolean;
}

/**
 * Keep the scroller mounted and only vary `height`/`scrollEnabled`; swapping
 * between a `ScrollView` and `View` remounts children and causes an infinite
 * layout loop.
 */
export function sheetScrollMetrics(
  contentHeight: number | null,
  maxHeight: number,
): SheetScrollMetrics {
  if (contentHeight == null) return { height: undefined, scrollEnabled: false };
  return {
    height: Math.min(contentHeight, maxHeight),
    scrollEnabled: contentHeight > maxHeight,
  };
}

export const SHEET_GAP = 8;

// Portrait iPhone display radii in CSS pixels.
const SCREEN_CORNERS: Record<string, number> = {
  '375x812@3': 44,
  '390x844@3': 47.33,
  '393x852@3': 55,
  '402x874@3': 62,
  '414x896@2': 41.5,
  '414x896@3': 39,
  '420x912@3': 62,
  '428x926@3': 53.33,
  '430x932@3': 55,
  '440x956@3': 62,
};

export function screenCornerRadius(width: number, height: number, pixelRatio: number): number | null {
  return SCREEN_CORNERS[`${width}x${height}@${pixelRatio}`] ?? null;
}
