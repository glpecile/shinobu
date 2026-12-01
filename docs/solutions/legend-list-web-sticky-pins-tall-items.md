# Legend List pins a tall sticky item for its whole height on web

**Seen 2026-12-01** on `/diary` in Firefox for Android and Chrome (390 px).
Scrolling a month left its calendar fixed at the top while that month's day
headers and rows scrolled over its lower half. The streak and mix legend
showed through the rows.

## Cause

#555 listed each month calendar in `stickyHeaderIndices` so its top would push
the previous month's last pinned day out, on the assumption that the calendar
never pins because a day header follows it. That holds on native, where the
next sticky item pushes the pinned one up by a translate as soon as their
edges meet.

Web is different (`@legendapp/list` 3.9.2, `react-native.web.mjs`). The active
sticky container gets `position: sticky; top: <offset>` and
`zIndex: itemIndex + 1000`. Nothing pushes it: it stays stuck until the next
sticky index scrolls past the top, and every later container paints over it.
A 537 px calendar therefore stayed stuck while its own rows ran over it.
Non-sticky containers get no z-index, and each container has
`contain: paint`, so a child's z-index cannot lift a non-sticky item above a
pinned one.

## Fix

A zero-height `month-edge` row sits above each calendar and is the sticky
index; the calendar is not. On native the edge pushes the previous day out
with the calendar's top, as before. On web the edge becomes the active sticky
item when the calendar's top reaches the top, which releases the previous
day header, and it pins nothing visible. `getFixedItemSize` returns 0 for the
edge: Legend List averages only sizes above 0, so it would otherwise place each
unmeasured edge at `estimatedItemSize` and move the rows below when it mounts.

On web the previous day header now covers the top of the next calendar for
about one header height, then leaves in one frame. A slide would need a short
sticky month head (the month name) in place of the edge.

A Playwright probe at 390 × 844 scrolled the diary in 24 steps and flagged a
pinned cell taller than 150 px or two overlapping unpinned cells. It flagged
11 of 24 steps in Firefox and Chromium before the fix and 0 of 24 after.

**Rule:** on web, list only short items in `stickyHeaderIndices`. A sticky item
stays stuck at its full height until the next sticky index reaches the top.
