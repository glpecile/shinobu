# A held skeleton overlaps rows that render from the same query

**Seen 2026-12-01** on `/details/tmdb/tv-1396` at 390 px, "Slow 4G", cache off.
The season list jumped up 228 px about 300 ms after it appeared (CLS 0.23).

The seasons heading is a `SuspenseSection` whose fallback drew the heading
and three placeholder rows. The real season rows are list cells that read
the same query with `useQuery`, so they render the moment it lands. The
boundary holds its skeleton for `SKELETON_HOLD` (300 ms), so for that hold
both the three placeholder rows and the real rows were on screen. When the
hold ended, the placeholders went away and every real row moved up by their
height (3 × 68 px rows + 2 × 12 px gaps = 228 px).

The fallback now takes `rows` (`row` for anime) and drops the placeholder
rows once the query has data. The boundary still holds only the heading
skeleton, which matches the real heading.

Three placeholder rows were also a guess: Breaking Bad has six (five seasons
and Specials), so the content under the list still moved 240 px when the
rows landed. The TMDB catalogue, which the detail screen now waits for,
carries `seasonCount` (TMDB's `seasons` array, specials included). The
skeleton draws up to 10 rows and a spacer holds the height of the rest. The
header with placeholders measured 1212 px and the real heading plus rows
744 + 468 px. The real rows come from Trakt when the user has Trakt
credentials, and Trakt can list a different number of seasons.

Chrome still reports a shift for this swap. Legend List keeps the header and
the cells in separate nodes, so the cell container moves up by the
placeholder height while its new rows fill the same pixels. Check the
content under the list (Cast) before you treat that entry as a jump.

**Rule:** a fallback that stands in for content rendered outside its
boundary must drop that part as soon as the outside content renders.
