# Legend List sticky headers cover sibling overlays on web

Sticky day headers on `/diary` painted over `ScrollToTopFab` on web.

## Cause

`@legendapp/list`'s `PositionViewSticky` in `react-native.web.mjs` sets
`zIndex: itemIndex + 1000` on sticky header containers. Its outer scroll `div`
has `overflow: auto` but no stacking context, so those z-indices escape the
list and paint over later sibling overlays.

## Fix

`src/components/List/index.web.tsx` applies `isolation: 'isolate'` in every
web list's base style. This traps internal z-indices without breaking
`position: sticky` or needing fragile z-index bumps on overlays. Vertical
scrolling lists keep their flex sizing, and caller styles come last.

**Rule:** isolate the web list's stacking context so sticky headers stay below sibling overlays.
