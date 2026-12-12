# Shinobu

Expo (web, iOS, Android) media tracker that logs to Simkl, Trakt, AniList,
Letterboxd, Serializd and Hardcover. Check changes with `bun lint`,
`bun typecheck` and `bun run test`.

Agents may write to a tracker (log, edit, rate, list, delete) only from a test
account, to check a change works. `grep '^TEST_ACCOUNTS=' .env.local` lists
them. Before the first write to each tracker, compare the account the app shows
next to it under "Write to", or in Settings, with that list. For Simkl, compare
the id in the profile URL. If the account is not listed, or the list is missing,
do not write. To sign in, type `{{secret:TEST_EMAIL}}` and
`{{secret:TEST_PASSWORD}}` with Argent. Never put a test account's name, id or
email in the repo, a commit or a PR. Automated tests and scripts use a fake
`fetch`, never the live API.

Do not add a dependency that does the job of one already installed: a second
test runner, date library, HTTP client or state store. Use the installed one.
Do not add a package that requires such a duplicate. To change tools, replace
the old one and remove it in the same change.

Before UI work, read `DESIGN.md`. Before perf-sensitive work (queries,
invalidation, persistence, lists, hot loops, animation), load the
`rn-perf-findings` skill in `.agents/skills/`.
