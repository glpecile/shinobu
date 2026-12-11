<p align="center">
  <img src="./assets/images/splash-icon.png" alt="忍" width="140" />
</p>

<h1 align="center">Shinobu (忍)</h1>

<p align="center">One app for every media tracker you use. Log a movie, show, anime, manga, or book once, and Shinobu writes it to each tracker you've connected.</p>

<p align="center">
  <img src="./docs/images/screenshot-home.png" alt="Shinobu home on web with the expanded sidebar, the six tracker icons, the &quot;One log. Every tracker.&quot; headline, a connect button, and a wall of film and anime posters" />
</p>

<details>
  <summary>See the collapsed web sidebar</summary>
  <img src="./docs/images/screenshot-home-collapsed.png" alt="The same home screen with the sidebar collapsed to icons" />
</details>

<p align="center">
  <img src="./docs/images/screenshot-details.png" width="49%" alt="The detail page for MONOGATARI Series: OFF &amp; MONSTER Season, with the title and overview beside the poster, then progress, seasons, and related anime and manga from AniList" />
  <img src="./docs/images/screenshot-person.png" width="49%" alt="NISIOISIN&#39;s person page with a biography, format filters, and works grouped by year" /><br />
  <sub>A detail page and NISIOISIN's works. Neither needs a tracker. TMDB and AniList supply everything on screen.</sub>
</p>

## What it does

Shinobu works with Simkl, Trakt, AniList, Letterboxd, Serializd, and Hardcover. You connect the ones you use, each through its own sign-in. Simkl needs no setup. Trakt needs your own API client id and secret.

- **Log once.** Mark something watched and Shinobu sends it to every connected tracker that handles that kind of media, in parallel. Each tracker reports its own result, so one failure doesn't hide the others.
- **Offline logs.** A log you confirm without a connection waits on the device and goes out when the network comes back.
- **Books and manga.** Books go to Hardcover. You enter progress in pages or percent, and Hardcover stores pages. Manga goes to AniList. When a Hardcover book is a volume of an AniList manga or light novel, a log goes to both, and AniList counts volumes.
- **One feed.** History from every connected tracker merges into one timeline, and Continue Watching and Continue Reading sit on the home screen. If one tracker is down, you lose its rows, not the screen.
- **One diary.** Every watch and read log from every tracker, newest first. Two trackers that log the same title on the same day show one row. A monthly calendar counts your streaks and the split between movies, TV, and reading.
- **One watchlist.** Every tracker's watchlist on one poster wall, filtered by tracker. When you add a title, the picker shows which trackers already have it.
- **Lists.** Browse and edit your Letterboxd, Serializd, and Hardcover lists, and add a title to a list from its detail page.
- **Pause and drop.** Pause or drop a series or book on every tracker that supports it.
- **No account, no backend, no database.** Each tracker's token is its session. Tokens stay on your device, in app storage on iOS and Android and in the browser's local storage on web. They are not encrypted at rest yet. Nothing about you is stored anywhere else.
- **Up Next in your timezone.** An episode counts as watchable once it has aired where you are, not where the show airs.
- **Local release notifications.** iOS and Android schedule reminders for upcoming episodes on the device. There is no push server.
- **A link when a write can't happen.** If a tracker rejects a write, or can't take one on your platform, you get a link to that title on the tracker so you can log it there.
- **Detail pages.** TMDB supplies metadata, with Trakt and AniList as fallbacks. Hardcover covers books, with their authors, series, and the lists that include them. Pages show cast, crew, seasons, related titles, and ratings. AniList titles add characters, staff, recommendations, and tags. A Variants row opens the same title as TMDB, AniList, Simkl, or Letterboxd lists it.
- **Discussions.** Detail pages show recent threads about the title from the matching subreddit (r/anime, r/movies, or r/television) and the matching 4chan catalogs (/a/, /tv/, /co/).
- **Episode pages.** Swipe between episodes on iOS and Android, or use the arrow keys on web.
- **Person and studio pages.** A person's or studio's work on one timeline, newest first, filtered by format and role.
- **Anime seasons.** Each season's anime from AniList, filtered to TV or films and grouped into Watching, On your watchlist, Seen, and New to you.
- **Four platforms.** Web, iOS, iPadOS, and Android build from one Expo project.

## Tech stack

|                                                                                                                                                                     |                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Expo](https://expo.dev) + [Expo Router](https://docs.expo.dev/router/introduction/)                                                                                | One codebase for all four platforms, with file-based routing. [CNG](https://docs.expo.dev/workflow/continuous-native-generation/) generates the native projects, so they are never committed.                                                                                                                                                           |
| [Uniwind](https://docs.uniwind.dev)                                                                                                                                 | Tailwind CSS for React Native, from the Unistyles team. Theme tokens have light and dark values.                                                                                                                                                                                                                                                        |
| [TanStack Query](https://tanstack.com/query)                                                                                                                        | Every read and write, with caching, invalidation, and writes to several trackers at once. The cache persists on the device, so a cold start shows the last data.                                                                                                                                                                                        |
| [Effect](https://effect.website)                                                                                                                                    | Typed errors, retries, and rate-limit backoff in the provider layer. No component sees an Effect.                                                                                                                                                                                                                                                       |
| [Nitro Modules](https://nitro.margelo.com)                                                                                                                          | [`react-native-mmkv`](https://github.com/mrousavy/react-native-mmkv) stores tokens and local state. [`react-native-nitro-fetch`](https://github.com/margelo/react-native-nitro-fetch) sends requests through Cronet or URLSession on native. [`nitro-webview`](https://github.com/l2hyunwoo/nitro-webview) runs the tracker sign-in and write WebViews. |
| [Legend List](https://github.com/LegendApp/legend-list)                                                                                                             | Virtualized lists everywhere, behind one `components/List` wrapper. It is pure TypeScript and runs on web.                                                                                                                                                                                                                                              |
| [expo-image](https://docs.expo.dev/versions/latest/sdk/image/) + [galeria](https://github.com/nandorojo/galeria)                                                    | Posters cache in memory and on disk, so long grids don't run out of memory. Tap a poster or headshot to zoom, through Galeria on native and a lightbox on web.                                                                                                                                                                                          |
| [Ionicons](https://github.com/oblador/react-native-vector-icons/tree/master/packages/ionicons)                                                                      | UI icons, bundled as a font on every platform.                                                                                                                                                                                                                                                                                                          |
| [pressto](https://github.com/enzomanuelmangano/pressto)                                                                                                             | Every pressable on iOS and Android. Presses animate and drop repeats, on top of gesture-handler and Reanimated.                                                                                                                                                                                                                                         |
| [pulsar](https://github.com/software-mansion/pulsar)                                                                                                                | Haptics on selections and toggles, and when a write succeeds or fails. Native only, since iOS Safari has no haptics API.                                                                                                                                                                                                                                |
| [@expo/ui](https://docs.expo.dev/versions/latest/sdk/ui/) + [bottom sheet](https://github.com/software-mansion-labs/react-native-bottom-sheet)                      | Native SwiftUI and Compose controls such as date pickers and switches, plus the sheets for card actions and log confirmation.                                                                                                                                                                                                                           |
| [sonner](https://sonner.emilkowal.ski) + [sonner-native](https://github.com/gunnartorfis/sonner-native)                                                             | Toasts on web and native.                                                                                                                                                                                                                                                                                                                               |
| [react-hook-form](https://react-hook-form.com) + [zod](https://zod.dev)                                                                                             | The connect forms, new lists, and the log sheet. Client ids, tokens, and list names are checked before a request goes out.                                                                                                                                                                                                                              |
| [norph](https://glpecile.github.io/norph/)                                                                                                                          | Text that morphs in place when your state changes it, such as progress counts and the episode number on the log button. A Reanimated port of [torph](https://torph.lochie.me), written for this app, that runs on iOS, Android, and web.                                                                                                                |
| [react-native-keyboard-controller](https://github.com/kirillzyusko/react-native-keyboard-controller)                                                                | Keyboard avoidance that behaves the same on every platform.                                                                                                                                                                                                                                                                                             |
| [expo-notifications](https://docs.expo.dev/versions/latest/sdk/notifications/) + [expo-background-task](https://docs.expo.dev/versions/latest/sdk/background-task/) | Release reminders scheduled on the device and refreshed in the background.                                                                                                                                                                                                                                                                              |
| [TMDB](https://www.themoviedb.org)                                                                                                                                  | Metadata for detail, person, and studio pages. Never a tracker.                                                                                                                                                                                                                                                                                         |
| [Cloudflare Workers](https://developers.cloudflare.com/workers/)                                                                                                    | Hosts the web build and its link-preview images, rendered with [Takumi](https://takumi.kane.tw). Four relays with exact path allowlists cover the APIs that block browser requests: Serializd, Letterboxd reads, the 4chan catalogs, and Reddit search.                                                                                                 |
| [React Compiler](https://react.dev/learn/react-compiler)                                                                                                            | Memoizes for us, so lint bans `useMemo` and `useCallback`.                                                                                                                                                                                                                                                                                              |
| [bun](https://bun.sh)                                                                                                                                               | Package manager, script runner, formatter, and test runner through `bun:test`. There is no Jest.                                                                                                                                                                                                                                                        |
| [oxlint](https://oxc.rs)                                                                                                                                            | Most of the repo's conventions are lint rules, so a broken one fails CI instead of waiting for review.                                                                                                                                                                                                                                                  |
| [outtrue](https://jakub.kr/outtrue)                                                                                                                                 | Design-system lint rules: tokens over raw values, layout-only `className` on shared components, and imports that only go down a layer.                                                                                                                                                                                                                  |

## Getting started

> [!NOTE]
> Shinobu links native Nitro modules, so it can't run in Expo Go. iOS and Android need a custom dev client.

Copy `.env.template` to `.env.local` and fill in what you have. Every value is
optional, and features without a credential stay off.

```sh
bun install

bun web            # run in the browser
bun ios            # build and run the iOS dev client
bun android        # build and run the Android dev client

bun ios:clean      # regenerate the native project first, needed after
bun android:clean  # app.json, config plugin, or native dependency changes
```

Web development also needs the Worker running, because Metro doesn't serve `/api/*`:

```sh
bun run dev:worker  # wrangler dev on :8787 for the proxies and link previews
```

### Formatting

Bun's formatter, configured in [`bunfig.toml`](bunfig.toml). Running it is optional, and CI doesn't check it.

```sh
bun fmt          # format the repository
bun fmt --check  # check formatting without writing
```

### Checks

```sh
bun lint               # conventions, imports, class names, guarded navigation
bun typecheck          # bun check
bun run test           # bun:test with per-file isolation
bun run test:ui        # Bombadil property-based UI exploration against web
bun run test:ui:sweep  # Bombadil sweep of every layout at every breakpoint, offline on fixtures
bun run test:ui:demo   # Bombadil stress test on /up-next-demo (Demo/Worst/1,000 cards)
bun check:links        # probe the provider URLs the app depends on
bun check:log-plans    # check episode log plans with live public data
```

[`ci.yml`](.github/workflows/ci.yml) runs `lint`, `typecheck`, and `test` on every PR and on every push to `main`. Provider URLs break on their own schedule, not because of a diff, so [`link-health.yml`](.github/workflows/link-health.yml) runs `check:links` daily and on PRs that touch the provider layer. `test:ui:sweep` runs on your machine before each commit that changes the UI, once you turn the hook on with `git config core.hooksPath .githooks`. `test:ui` runs locally on demand. It builds the web export and serves it through `wrangler dev`, so the `/api/*` proxies answer as in production. Pass `-- --headed`, `-- --time-limit 2m`, or `-- --url http://localhost:8081` to test a server that is already running. Bombadil ships binaries only for macOS on Apple silicon and for Linux.

`check:log-plans` checks the first and latest aired episodes for up to 70 popular airing TV, TV_SHORT and ONA entries, plus pinned hard cases. It needs `EXPO_PUBLIC_SIMKL_CLIENT_ID` and `EXPO_PUBLIC_TMDB_TOKEN`. It uses live public data and the real log planner. Public Simkl IDs fill the lookup cache; account state and session refresh are outside this check. The HTTP guard blocks provider writes. Unknown or ambiguous episode matches appear as unproved in the summary. Wrong skips, wrong numbers and read errors set a non-zero exit code. [`log-plan-health.yml`](.github/workflows/log-plan-health.yml) runs this check each day and on manual request.

Refresh the three regression fixtures with `bun scripts/fetch-franchise-fixtures.ts --only=213805,203275,146065`. This command uses the same environment values and read guard.

Lint needs Node.js 24, which loads the TypeScript plugin natively. CI pins it.

Design-system rules come from outtrue (`design-system/*`) and are configured in
`.oxlintrc.json`. Custom rules live in [`oxlint-plugin-shinobu/`](oxlint-plugin-shinobu/index.ts),
one rule and its test per file in `rules/`. To add one, register it in
`index.ts` and enable it in `.oxlintrc.json`. The test runner turns on only the
rule under test.

### Web

```sh
bun run build:web   # static export
bun run deploy:web  # export, then wrangler deploy
```

The web build is live at [shinobu.glpecile.xyz](https://shinobu.glpecile.xyz).

## Releases

Android releases build from a tag on free GitHub-hosted runners, without EAS. `bun release:bump patch|minor|major|X.Y.Z` updates `expo.version` and `expo.android.versionCode` together. Pushing the matching `vX.Y.Z` tag starts [`release.yml`](.github/workflows/release.yml). It builds signed universal and arm64-v8a APKs, checksums both, and publishes a GitHub Release with notes grouped by type.

[`android-warm.yml`](.github/workflows/android-warm.yml) runs a universal release build on `main` whenever a native input changes, and once a week. GitHub scopes caches per ref, so this build fills the Gradle cache that tag builds restore. It also catches a broken Android build before you tag. The full runbook is in [`docs/releasing.md`](docs/releasing.md).

## Docs

- [`AGENTS.md`](AGENTS.md) holds the few rules no check enforces. `bun lint`, `bun typecheck` and `bun run test` enforce the rest.
- [`docs/releasing.md`](docs/releasing.md) is the release runbook.

## License

[GPL-3.0-only](LICENSE).
