# Serializd retry reads the diary back to the first send

Follow-up to #543. A Serializd log that got no answer can be retried from the
log sheet, from Diary > Pending, or by the replayer. Today that retry reads
only diary page 1 for a single episode, and it cannot check a batch at all.
So a retry can resend a log that landed (a second diary entry) or report a
log that did not land as unknown.

This plan records when the first try was sent. A retry then reads the diary
back to that try and decides from the server's `dateAdded`.

## Evidence

Read-only probe of `GET /user/glp/diary?page=N` on 2026-11-29 (pages 1 to 6,
10, 20, 40 and 77 of 77). No write was sent.

- A page holds 24 reviews. `totalReviews` is `null`. `totalPages` is set.
- **The diary pages by `backdate`, newest first, not by `dateAdded`.** No
  sampled page had a `backdate` out of order. Pages 2, 4 and 5 had `dateAdded`
  out of order. Example: `dateAdded 2026-11-15T13:27:05Z` with
  `backdate 2026-11-14T13:26:00Z` sits after an entry added on 2026-11-14.
  This corrects KTD8 of plan 0017 and
  `docs/solutions/serializd-diary-backdate-vs-date-added.md`, which this
  branch updates.
- A log made at once has `dateAdded` 1 to 7 s after its `backdate` (page 1).
  That gap is client clock skew plus request time.
- Both timestamps are whole seconds (`2026-11-29T15:25:01Z`).
- One page took 1.8 to 2.4 s from a desktop connection.
- No sampled entry was season-level, so the batch entry shape (no
  `episodeNumber`) is known only from plan 0017 and `normalizeDiaryReview`.

The page order changes the stop rule. A retry cannot stop at the first send
time. The entry it looks for sits at its `backdate`, which is the log's
`watchedAt` when the user picked a day, or the send time when not. So the read
stops at the older of the two.

## Decisions

### Record the first send time

The field is `sentAt`: epoch ms, read from the device clock just before the
write that may have landed. A later try never moves it forward. It is the
earliest try, because any try could be the one that landed.

- `LogMediaVariables.retryOf.sentAt?: number` (`fan-out.ts`).
- `LogMediaResult.sentAt?: number`. `useLogMedia` sets it to
  `retryOf?.sentAt ?? Date.now()`, read just before `fanOutLog`.
- Log sheet (`log-confirm-sheet.tsx`): `retry()` copies `result.sentAt` into
  its `retryOf` state. That state is in memory, so nothing migrates.
- Pending queue (`pending-logs.ts`): `PendingLog.sentAt?: number` on the
  record, not on each leg. A record is one watch, and an earlier time only
  makes the read go back further.
  - `beginReplay` sets `sentAt ??= now` before it sends.
  - `queuePendingLog` takes `sentAt` for an `uncertain` record (an
    interactive write with no answer).
  - `takePendingLegs` also returns the earliest `sentAt` of the records it
    takes a maybe-landed leg from. `queuePendingLog` and the hand-log path in
    `useLogMedia` carry it into the new record or the `retryOf`.
  - `retryPendingLog` and `checkLegs` keep the field (they spread the record).
    `queuedAt` is not a substitute: Try again resets it, and an interactive
    record stamps it after the send.
  - The replayer passes `record.sentAt` in `retryOf`.
- MMKV stores the record as JSON, so the new field is optional. A record
  saved before this change has no `sentAt`. Default: it keeps today's check
  (diary page 1 for one episode, unknown for a batch). No migration code. The
  queue drops a record after 7 days, so the fallback ends by itself. See open
  question 1.

### Read the diary on a retry

`planLogWrite` passes `sentAt` and `watchedAt` to `providerHasWatch` for a
target in `retryOf.unanswered`. Only the Serializd case reads it. An `unsent`
target never left the device, so it keeps today's read.

New Effect in `lib/providers/serializd/diary.ts`:
`serializdLogLanded(deps, { tmdbId, episodes, sentAt, backdate })` →
`Effect<boolean | null, ProviderError>`. It reuses the request in
`getSerializdDiary` (one private raw-page helper both call) and
`normalizeDiaryReview` for the season number.

1. Expected entries: one per season in the log, as `logToSerializd` writes
   them. A season with one distinct episode expects an episode-level entry
   with that number. A season with more expects a season-level entry (no
   episodes). A year-based season (`isYearBasedSeason`) is left out, because
   the write skips it.
2. Read page 1, 2, … in order. A review counts only when it is for this
   `tmdbId` and season, has the expected shape, and its `dateAdded` is no
   earlier than `sentAt - MARGIN`.
3. Stop with the answer:
   - Every expected entry found: `true`. The write landed. Skip the resend.
   - The page's oldest `backdate` is earlier than
     `min(backdate ?? sentAt, sentAt) - MARGIN`, or the last page is read:
     - none found: `false`. The write did not land. Send it.
     - some found: `null`. A multi-season batch landed in part (open
       question 4).
   - Page `PAGE_CAP` read and neither stop reached: `null`.
4. `null` on a retry of an unanswered target goes to `unconfirmed`, so
   `withUnconfirmed` refuses the write: "Couldn't check whether the last try
   reached Serializd, so it wasn't sent again." That is the existing
   per-provider error. The log sheet and Diary > Pending show it with the
   `providerItemUrl` link. In a replay the leg stops as `failed` with
   `sent: true`, so the next Try again reads again. A read with no answer
   keeps today's handling (`unread` in a replay, `null` in the sheet).

The read does not use the cached infinite diary. Its normalized entries have
no `dateAdded`, and a page cached before the send cannot prove absence.

### The numbers

- `MARGIN = 5 * 60_000` (5 min). It covers the device clock running ahead
  of Serializd's. The probe saw `dateAdded` 1 to 7 s after a fresh `backdate`,
  and a phone on network time is within seconds of UTC, so 5 min leaves wide
  room for a hand-set clock. On the `backdate` side both values come from the
  device clock; the margin there only covers Serializd cutting milliseconds.
  The cost of a larger margin: an entry for the same episode that the user
  added on serializd.com up to 5 min before the first send counts as this
  log. A device clock more than 5 min ahead of the server makes a landed
  write look absent, and the retry sends a duplicate.
- `PAGE_CAP = 5` (120 entries). On the probed account, one page spans 4 to
  23 days (page 1: 12 days). So 5 pages cover about a month of logs at that
  rate: a log watched today and queued up to the 7-day limit is found on
  page 1 or 2. A log backdated further than 5 pages reads as unknown and is
  not sent. At about 2 s a page, the read takes up to about 10 s, and the
  sheet shows `loading` on its trigger for that time. See open question 2.

Both are constants in `diary.ts` beside the function, each with a one-line
comment that points here.

### PERF.md

- Requests, "load the other pages in parallel": not followed, on purpose.
  The stop depends on each page, and most retries stop on page 1. The cap
  bounds the sequence.
- Invalidation: no change. A skipped retry already counts as landed and
  invalidates the Serializd reads (`landed` in `useLogMedia`).
- Effect: the read is one top-level Effect, named, run once per retry. No
  per-row function.

## Files

| File | Change |
| --- | --- |
| `src/features/log-media/fan-out.ts` | `retryOf.sentAt`, `LogMediaResult.sentAt`. |
| `src/features/log-media/use-log-media.ts` | Stamp `sentAt` before `fanOutLog`. Return it. Pass `sentAt` and `watchedAt` to `providerHasWatch` for unanswered targets. The Serializd case calls `serializdLogLanded` when it has `sentAt`. Carry `takePendingLegs`'s `sentAt` into the hand-log `retryOf` and `queuePendingLog`. |
| `src/features/log-media/pending-logs.ts` | `PendingLog.sentAt`. `beginReplay`, `queuePendingLog` and `takePendingLegs` as above. |
| `src/features/log-media/pending-log-replayer.tsx` | Pass `record.sentAt` in `retryOf`. |
| `src/features/log-media/log-confirm-sheet.tsx` | `retryOf` state gets `sentAt` from the result. |
| `src/lib/providers/serializd/diary.ts` | `serializdLogLanded`, its two constants, the shared raw-page helper. |
| `src/lib/providers/serializd/index.ts` | Export `serializdLogLanded` only if a caller imports through the barrel. `use-log-media.ts` imports `diary.ts` directly today, so probably not. |
| `docs/solutions/serializd-diary-backdate-vs-date-added.md` | Page order is `backdate` (done on this branch). |
| `docs/solutions/serializd-watchlist-clears-watched.md` | The reconcile paragraph #543 wrote: a retry now reads back to the first send. |
| `docs/solutions/offline-reads-and-queued-logs.md` | One rule: a record keeps its first send time, and a Serializd retry reads the diary back to it. |

Kept out of the diff: `serializd/progress.ts`, `getRawShowProgress`,
`useSerializdProgressQuery` and `serializdQueryKeys.progress`. Another branch
removes them.

## Tests

Sized like the neighbours. No test sends a write.

- `src/lib/providers/serializd/diary.test.ts`: one `test.each` over
  `serializdLogLanded` with a stubbed `fetch`, one row per branch:
  - an episode entry added after `sentAt` on page 2 → `true` (pages on);
  - the same episode added before `sentAt - MARGIN`, then a page past the
    `backdate` bound → `false` (the old watch is not this log);
  - a batch's season-level entry after `sentAt` → `true`;
  - one of two seasons found → `null`;
  - `PAGE_CAP` full pages, bound not reached → `null`.
- `src/features/log-media/use-log-media.test.ts`: change the two rows of the
  existing "Serializd single-episode retry" `test.each` to pass
  `retryOf.sentAt` and give the stub entries a `dateAdded`. Add one row: a
  batch retry whose read hits the cap ends in `unconfirmed` and is not sent.
  That row also pins the `null` → refused path that #543 left untested.
- `src/features/log-media/pending-logs.test.ts`: extend "the same watch
  queued twice is one record…" to assert the new record keeps the first
  `sentAt`. Add one test: `beginReplay` stamps `sentAt`, and a second
  `beginReplay` keeps the first value.
- The log sheet has no test file. Its change is one field.

## Verification

- `bunx oxlint src worker scripts plugins oxlint-plugin-shinobu`,
  `bun test --isolate src worker scripts oxlint-plugin-shinobu`, the
  typecheck script, `git diff --check`.
- One read-only probe of the diary is already done above. No write to
  Serializd, so the season-level entry and the `backdate` that Serializd
  stores for a Shinobu write stay unverified on the live API.
- Hot reloads: all changes are in `src/`. No native rebuild.

## Open questions

1. **Records saved before this change.** They have no `sentAt`. Default:
   keep today's check for them (page 1 for one episode, unknown for a batch)
   until the 7-day limit drops them. Alternative: treat every such Serializd
   leg as unknown and refuse it with the link. That is stricter, and it makes
   a single-episode retry worse than today for up to 7 days.
2. **Page cap.** 5 pages (about 10 s, about a month on the probed account) or
   10 pages (about 20 s, about two months). A log backdated past the cap is
   always refused with the link on a retry.
3. **Margin.** 5 min. Smaller means a device clock ahead of the server can
   cause a duplicate sooner. Larger means an older entry for the same episode
   is more likely to count as this log.
4. **A multi-season batch that landed in part.** Default: unknown, refused
   with the link, because a resend writes every season again. Sending only
   the missing seasons needs `logToSerializd` to take a season filter, which
   this plan does not build. The same case covers a season the first try
   skipped because Serializd had no season id.
5. **Diary watermark.** `readTo` is the page's oldest `dateAdded`. With
   pages ordered by `backdate`, the cut stays gapless while each entry's
   `backdate` is no later than its `dateAdded`, but it is higher than it must
   be. The oldest `backdate` is the exact cut. Default: leave it, and list it
   as a follow-up.
