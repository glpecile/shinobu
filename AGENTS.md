# Shinobu agent conventions

Shinobu (忍) is a DB-less, cross-platform media tracker (Expo: web, iOS,
Android). Simkl, Trakt, AniList, Letterboxd, Serializd, and Hardcover are
symmetric, opt-in providers. A log writes to every connected provider it
applies to, and reads merge them into one feed. There is no Shinobu account,
backend, or database. A provider's token is its session.

`bun lint`, `bun typecheck` and `bun run test` enforce most conventions. Each
lint message names its fix. This file holds only what they can't check. When a
rule here can become a lint rule or test, make it one and delete the prose.

## Scope

Build only what the task asks for. No interface with one implementation, no
factory for one product, no config for a constant, no scaffolding for a later
PR. Reuse the repo, then the platform, then an installed dependency. A bug fix
is one guard where every caller routes through. An unrelated bug you notice is
a follow-up in your summary.

Prefer a [Nitro Modules](https://nitro.margelo.com) library over a
bridge-based one. Never patch a dependency without the owner's approval; the
conventions test fails until they give it.

## Tests

Write as few tests as cover the change, only where the repo already tests that
kind of change, sized like the neighbouring `*.test.ts`. Read the existing
tests for that code first, extend one that pins the branch, and never add a
second. One case per branch. Don't test constants, query-key shapes,
pass-throughs, or library behaviour. Keep timezone and air-time boundaries,
regressions tied to `docs/solutions/`, and proxy allowlists. Delete the tests
your change made redundant.

## Comments

Comment functions with how they are used. Inside a body, comment only a
reason, a constraint, a platform trap, or where a number came from. Never
restate the code or describe an earlier version.

## State

Add state only for a fact nothing else owns: a draft, a selection, an open
sheet. Fetched data stays in its query. Hold an id and resolve the item from
query data, never a copy in state, context, or a form. A form holds only the
user's edits over the fetched values. A promise's pending, result, and error
come from `useQuery`, `useMutation`, or `useTransition`, never from `setState`
around `await`. A side effect a press causes runs in that press's handler.

Expose separate components or hooks instead of a mode prop that picks a
different tree (`isEpisode`, `kind: 'show' | 'season'`). Parent and child state
lives in a context provider with subcomponents as properties
(`src/components/steps.tsx`).

## Providers, sessions, and log fan-out

- `src/lib/providers/registry.ts` declares each provider's media types, reads
  and writes; `src/lib/providers/routing.ts` holds all routing. Never branch on
  type or provider at a call site. Adding a provider widens the unions and the
  registry, nothing else.
- Simkl works out of the box with a bundled client id. Trakt ships no
  credentials and activates only with the user's own id and secret. Never
  propose a bundled Trakt key.
- `providerIsUsable` (`state/session/trakt-migration.ts`) gates every read and
  write. An unusable session shows the reconnect banner and is never cleared
  silently.
- Every Hardcover write lands on a member's real account. No agent, script,
  test or probe sends a Hardcover mutation, not even to check one works.
- A failed write reaches the caller as that provider's result, never a boolean
  or a throw. Never a dead-end error: a write the platform can't do, a failure,
  or a skip links to the item through `providerItemUrl`.
- Only a log confirmed offline waits (`features/log-media/pending-logs.ts`);
  other mutations fail offline with their links. Read
  `docs/solutions/offline-reads-and-queued-logs.md` before touching either.
- Respect each provider's rate limits. Read the provider's
  `docs/solutions/*` entry (Simkl: `simkl-rate-limits-and-write-lock.md`)
  before adding a request path.
- TMDB is metadata only, never a session or a write target.

## Web and CORS

The web app calls provider APIs from the browser. A provider without CORS is
native-only on web and never proxied. Test from a browser origin before
building a web read path, and record it in `docs/solutions/web-cors-*.md`. The
four `worker/*-proxy.ts` files are the only approved proxies; read each file's
header invariants before editing it. Local web dev needs `bun run dev:worker`
next to `bun web`.

## Product rules

- An episode is up next only once it has aired in the user's timezone. That
  comparison lives only in `lib/time/has-aired.ts`.
- No push server. Release notifications are scheduled locally.
- Screens use Suspense and error boundaries, not `if (isLoading)`. Wrap each
  independently fetched section in `components/suspense-section`. Content stays
  mounted through refetch and failed refresh. An empty list is a success with
  its own empty state.

## Native builds

`android/` and `ios/` are generated. Native changes go in `app.json`, a config
plugin, or a dependency. Tell the user whether a change hot reloads (`src/`)
or needs `bun ios:clean` / `bun android:clean`.

## Docs

- `DESIGN.md`: visual choices lint can't make. Read it before you add UI.
- `PERF.md`: review your diff against it before reporting done.
- Before writing Effect code (only in `lib/providers/` and `lib/http/`), read
  `node_modules/effect/AGENTS.md`.
- `docs/solutions/`: one file per solved bug or platform trap. Search it before
  planning, and add to it when you hit one. `docs/plans/`: a plan per feature.
- Vendored skills are pinned in `skills-lock.json`. Add one with
  `bunx skills add`; never edit one by hand. Update argent with
  `bun skills:argent`.
