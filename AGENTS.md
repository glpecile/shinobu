# Shinobu

Expo (web, iOS, Android) media tracker that logs to Simkl, Trakt, AniList,
Letterboxd, Serializd and Hardcover. Check changes with `bun lint`,
`bun typecheck` and `bun run test`.

Every Hardcover write lands on a member's real account. No agent, script, test
or probe sends a Hardcover mutation, not even to check one works.

Do not add a dependency that does the job of one already installed: a second
test runner, date library, HTTP client or state store. Use the installed one.
Do not add a package that requires such a duplicate. To change tools, replace
the old one and remove it in the same change.

Before UI work, read `DESIGN.md`. Before perf-sensitive work (queries,
invalidation, persistence, lists, hot loops, animation), load the
`rn-perf-findings` skill in `.agents/skills/`.
