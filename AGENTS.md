# Shinobu

Expo (web, iOS, Android) media tracker that logs to Simkl, Trakt, AniList,
Letterboxd, Serializd and Hardcover. Check changes with `bun lint`,
`bun typecheck` and `bun run test`.

Agents may send Hardcover mutations only from the test account, `glptest`, to
check a change works. Before the first write, confirm the name next to Hardcover
under "Write to", or in Settings, is `glptest`. On any other account, send no
Hardcover mutation. Automated tests and scripts use a fake `fetch`, never the
live API.

Do not add a dependency that does the job of one already installed: a second
test runner, date library, HTTP client or state store. Use the installed one.
Do not add a package that requires such a duplicate. To change tools, replace
the old one and remove it in the same change.

Before UI work, read `DESIGN.md`. Before perf-sensitive work (queries,
invalidation, persistence, lists, hot loops, animation), load the
`rn-perf-findings` skill in `.agents/skills/`.
