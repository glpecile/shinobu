# Warming provider connections ahead of the Up Next waterfall

## Symptom

Up Next is the heaviest home query: `fetchUpNextInputs` does a Trakt watched-shows
read, then fans out up to 20 per-show `progress/watched` reads (4 at a time) plus
an AniList list read. Cold, every one of those is the _first_ request to its host,
so it pays a full TCP + TLS (+ HTTP/2) handshake before any bytes move. The section
resolves last and slowest, which is what made its skeleton→content growth so
visible (see the skeleton-mirror note below).

## Fix — `react-native-nitro-fetch` prefetch (native only)

nitro-fetch pools connections per host (Cronet on Android, URLSession on iOS), so a
single throwaway request opens a pipe the real reads reuse. `lib/http/warm-connections.ts`
warms each connected provider's host root (+ TMDB, which every detail screen hits)
using two mechanisms:

- **`prefetch(url, { headers: { prefetchKey } })`** — warms the pool _this_ session, fired from the feed screen's
  mount effect, a beat before TanStack fires the real queries.
- **`prefetchOnAppStart(url, { prefetchKey })`** — registers a _persistent_ native
  prewarm that runs at process start on the next launch, before JS boots, so a
  returning user's first Up Next load can reuse the connection.

Both are best-effort (`.catch(() => {})`) and hit host roots with no auth — a
4xx/redirect back is fine, the connection is warmed regardless and provider reads
ignore the cached root response. The module self-guards to run once per session. The web sibling
(`warm-connections.web.ts`) is a no-op: browsers own their own connection pool and
there is no nitro-fetch on web.

Scope is deliberately narrow — only the hosts the home waterfall races against
(Trakt, AniList, Simkl) plus TMDB. Letterboxd/Serializd warm on their own read paths; this
is not a general "prewarm everything" hook.

## Nitro Fetch 1.8 request validation

`prefetch` requires a `prefetchKey` header before it calls the native transport.
The earlier `prefetch(url)` call rejected on every invocation, and the best-effort
catch hid the failure. Both warmup paths now supply the same key. The regression
test runs Nitro Fetch's real JavaScript validation with only its native JSI
boundary replaced, and checks that the warmup reaches that boundary.

These keys warm connections only. Provider reads do not supply them and do not
consume the cached root response. Android's startup replay is configured by the
Nitro Fetch Expo plugin in `app.json`; generated native files need no edits.

## Launch read replay

`lib/http/launch-replay.ts` goes past warming. `httpFetch` records the
provider reads that succeed in the first 10 s of a foreground launch, up to 20,
and registers each with `prefetchOnAppStart` under a hash of its method, URL,
headers and body. The next cold start fires them natively before JS loads, and
the session's first identical read claims the response if it's under 60 s old.

- **What replays.** Idempotent reads only: Trakt, TMDB and Simkl CDN GETs,
  Simkl's `/sync/activities`, and AniList GraphQL queries. Mutations are
  excluded. Simkl's `all-items` stays gated on activities in JS.
- **Claimed once per session.** Nitro's prefetch cache never evicts on read,
  so without this a refresh inside the TTL would receive the launch response.
- **Tokens.** Entries carry `Authorization` in Nitro's encrypted queue. A
  write to a token key in the session store drops them all and stops replay
  for that launch. Late responses cannot register the removed credentials,
  and a native registration already in flight removes itself when it finishes.
  Any TanStack mutation also stops replay before later reads can consume
  responses from before the write.
- **Fresh cache wastes the replay.** If the restored cache is still fresh, the
  replay goes unused. Every host on the list tolerates that volume.
- **Verified on the iPhone simulator.** Three cold launches: the second
  launch's cache was still fresh, so nothing was claimed. Clearing the cache
  before the third launch let it claim 10 reads, and 9 were served from the
  replay (`nitroPrefetched: true`). The miss was an AniList read the previous
  launch hadn't recorded.

## What it does _not_ fix

The waterfall's _depth_ (20 progress reads in 5 sequential waves) is inherent to
Trakt having no bulk-progress endpoint — warmup only removes the per-host handshake
from the first request to each host, not the round-trips. The perceived-jank fix is
the skeleton mirroring the resolved height (`features/feed/feed-skeleton.tsx`
`UpNextSectionSkeleton`), which removes the ~300px reflow on _all_ platforms; the
connection warmup is a native cold-start latency shave on top of it.
