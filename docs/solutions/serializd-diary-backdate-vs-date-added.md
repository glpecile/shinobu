# Serializd diary showed backdated logs on the day they were made

**Symptom:** log an episode with "Watched on" set to yesterday. Simkl and
Trakt show it on yesterday, but the Serializd row in the diary sits on today.
Serializd's own site shows the right day.

**Cause:** the diary normalizer set `watchedAt` to `dateAdded` (when the log
was created), not `backdate` (the day the user picked). It did this because
`/diary` pages by `dateAdded`, and the merge watermark used each provider's
oldest `watchedAt` as its frontier. Backdates are out of page order.

**Fix:** entries take `backdate`. `getSerializdDiary` returns the page's oldest
`dateAdded` as `readTo`, and `readFrontiers` (`features/diary/merge.ts`) uses a
provider's `readTo` before its entries. A log's backdate is normally no later
than its `dateAdded`, so every entry on a later page is older than `readTo`.
The cut stays gapless, and a backdated entry older than the cut waits until the
watermark reaches it. A log edited to a later day breaks that: it pops in above
the cut when its page loads.

`diaryStates` keeps the oldest `readTo` across pages, so the cut never rises.

## Correction: the diary pages by `backdate`

A read-only probe of `/user/glp/diary` on 2026-11-29 (10 of 77 pages, 24
reviews a page) found every page in `backdate` order, newest first. Three
pages had `dateAdded` out of order: an entry with `dateAdded`
2026-11-15T13:27:05Z and `backdate` 2026-11-14T13:26:00Z sits after one added
on 2026-11-14. So the server does not page by `dateAdded`, and the cause above
is wrong on that point.

`readTo` is now the page's oldest `backdate`, or its `dateAdded` when an
entry has no `backdate`. That is the exact cut: every later page holds
entries no newer than it, so the watermark has no gap. Entries merge by id,
so a review that shifts to the next page between two reads shows once. A log
edited to another day moves to that day's place in the page order, so it no
longer pops in above the cut. The old cut, the oldest `dateAdded`, was also
gapless but higher than it had to be.

A read that looks for one log must page by its `backdate`, not by when it was
sent (`docs/plans/0124-serializd-retry-diary-window.md`).
