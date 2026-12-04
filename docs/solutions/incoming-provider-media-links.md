# Incoming provider media links

## Platform constraints

Android filters for Letterboxd, IMDb, AniList and Hardcover are unverified. Shinobu does
not own their domains or their `assetlinks.json`. On Android 12+, users need
to enable supported domains under Settings, Apps, Shinobu, Open by default.
Do not add `autoVerify` or iOS associated domains for sites we do not control.

Both native platforms can open explicit links such as:

```text
shinobu://open?url=https%3A%2F%2Fletterboxd.com%2Ffilm%2Falien%2F
shinobu://open?url=https%3A%2F%2Fwww.imdb.com%2Ftitle%2Ftt0078748%2F
shinobu://open?url=https%3A%2F%2Fanilist.co%2Fanime%2F1
```

## Exact Letterboxd identity

On 2026-10-02, a plain GET of `https://letterboxd.com/film/alien/` returned 200. The body has `data-tmdb-type="movie" data-tmdb-id="348"`. Use this
identity for Simkl's public lookup. Do not guess the title from the slug or
call the challenged `/json/` or image endpoints. The web proxy's allowlist
remains unchanged; cold Letterboxd film resolution is native-only.

The same live probe resolved both IMDb `tt0078748` and TMDB movie `348` to
Simkl `53624`, Alien. Simkl's response only included its own ID, so retain
the incoming IMDb ID and the scraped TMDB ID when merging the resolved item.
Otherwise View on and exact metadata lookups lose the identity we already know.

## Hardcover book links

`hardcover.app/books/{slug}` routes to the details id
`hardcover-books-{slug}`, never `hardcover-{slug}`: a slug can be all digits
(a book titled "1984"), and `hardcover-{digits}` is a book id. The details
screen resolves the slug with one equality-filtered `books` read, then loads
the book by id. Every Hardcover read needs a session, so without one the link
shows "Not found", the Settings button, and the original page.

## Person links

`hardcover.app/authors/{slug}` routes to `/person/hardcover/authors-{slug}`,
with the same prefix as `books-{slug}`, because a slug can be all digits. The
author read filters `authors` and the books' `contributions` on the slug, so
it needs no separate id lookup. It needs a session too. On web, the prerender
has none, so the page waits for hydration before it reads.

`imdb.com/name/{nm id}` routes to `/person/imdb/{nm id}`. TMDB
`/find?external_source=imdb_id` gives the person id, and the TMDB person page
renders in place. Without a TMDB token, the link shows "Not found".

## Avoid link loops

Inbound links go through `+native-intent`. Outbound View on buttons and the
failed-lookup fallback use `openExternalUrl`, which opens a native in-app
browser instead of `Linking.openURL`. On Android, pass an explicit browser
package from `getCustomTabsSupportingBrowsersAsync`. Expo's `openBrowserAsync`
otherwise creates an unscoped VIEW intent, even for a Custom Tab. Sending an outbound provider link to
the OS would allow it to reopen Shinobu when the user enabled its domain.

List-header links and 4chan discussion links opt out with `{ inApp: false }`:
their paths do not match Shinobu's media intent filters, so `Linking.openURL`
can hand them straight to a browser or destination app. Their loading state
ends when the OS handoff resolves, not when the destination page finishes loading.

The Android filters need `bun android:clean`, not hot reload. After installing,
test both a cold and a warm launch with a supported HTTPS link and the explicit
scheme. Check View on still opens the external page and OAuth still returns to
`shinobu://redirect`.

## Shinobu's own links

`shinobu.glpecile.xyz` has an `autoVerify` filter. Android 12 and later verify
this host independently and open matching links in the app by default.
Android 11 and earlier require every declared web host to verify, so the
third-party provider hosts prevent automatic verification there.
[Android App Links verification](https://developer.android.com/training/app-links/verify-applinks)

Android fetches `/.well-known/assetlinks.json`, served from `public/`, and
matches the app's signing certificate against the SHA-256 fingerprint.
Read that fingerprint from a release APK with `apksigner verify --print-certs`.
Builds signed with a different key use Android's standard unverified link
handling. The router keeps the path and query for the supported prefixes.

IMDb uses locale prefixes such as `/es/name/nm3122113/`. The manifest matches
two-letter language codes and language-region pairs before IMDb ID paths.
`mediaLinkRoute` strips the locale prefix when it resolves these links.
