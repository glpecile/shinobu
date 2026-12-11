import { plugin } from 'bun';
import { expect, test } from 'bun:test';

plugin({
  name: 'og-assets',
  setup(build) {
    build.onLoad({ filter: /\.(ttf|wasm)$/ }, async ({ path }) => {
      const bytes = await Bun.file(path).arrayBuffer();
      return {
        exports: { default: path.endsWith('.wasm') ? new WebAssembly.Module(bytes) : bytes },
        loader: 'object',
      };
    });
  },
});

test('the renderer recovers from a failed init, and repeated uncached renders stabilize WASM memory', async () => {
  let failInit = true;
  let memory: WebAssembly.Memory | undefined;
  const instantiate = WebAssembly.instantiate;
  const cacheDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  WebAssembly.instantiate = (async (
    module: BufferSource | WebAssembly.Module,
    imports?: WebAssembly.Imports,
  ) => {
    if (failInit) {
      failInit = false;
      throw new Error('transient instantiate failure');
    }
    const result: WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource =
      await Reflect.apply(instantiate, WebAssembly, [module, imports]);
    const instance = ('instance' in result ? result.instance : result) as WebAssembly.Instance;
    if (Object.hasOwn(instance.exports, 'renderer_render'))
      memory = instance.exports.memory as WebAssembly.Memory;
    return result;
  }) as typeof instantiate;
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: { match: async () => undefined, put: async () => {} } },
  });
  try {
    const { handleOgImage } = await import('./og-image');
    const env = { ASSETS: { fetch: async () => new Response(null, { status: 404 }) } };
    const ctx = { waitUntil() {} };
    const render = async () => {
      const response = await handleOgImage(
        new Request('https://example.test/og/person/lookup/Probe.png'),
        env,
        ctx,
      );
      expect(response.status).toBe(200);
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.slice(0, 8)).toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    };
    await expect(render()).rejects.toThrow('transient instantiate failure');
    for (let i = 0; i < 5; i++) await render();
    if (!memory) throw new Error('renderer WASM memory was not observed');
    const before = memory.buffer.byteLength;
    for (let i = 0; i < 30; i++) await render();
    expect(memory.buffer.byteLength).toBe(before);
  } finally {
    WebAssembly.instantiate = instantiate;
    if (cacheDescriptor) Object.defineProperty(globalThis, 'caches', cacheDescriptor);
    else Reflect.deleteProperty(globalThis, 'caches');
  }
});

type Match = (request: Request) => Response | undefined;

async function withCaches<T>(match: Match, run: (puts: Array<[Request, Response]>) => Promise<T>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const puts: Array<[Request, Response]> = [];
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async (request: Request) => match(request),
        put: async (request: Request, response: Response) => void puts.push([request, response]),
      },
    },
  });
  try {
    return await run(puts);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'caches', descriptor);
    else Reflect.deleteProperty(globalThis, 'caches');
  }
}

const notFoundImage = () => new Response(null, { status: 404 });
const noAssets = {
  ASSETS: { fetch: async (_request: Request) => new Response(null, { status: 404 }) },
};
const ctx = (pending: Promise<unknown>[] = []) => ({
  waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
});

test('only /og/<path>.png is a card image; cached images serve as is, cards render and cache without bad images, and pages without a card 404', async () => {
  {
    const { isOgImageRequest } = await import('./og-image');
    expect(isOgImageRequest(new URL('https://example.test/og/site.png'))).toBe(true);
    expect(isOgImageRequest(new URL('https://example.test/og/site.jpg'))).toBe(false);
    expect(isOgImageRequest(new URL('https://example.test/x/og/site.png'))).toBe(false);
  }

  {
    const { handleOgImage } = await import('./og-image');
    const hit = new Response('cached');
    const keys: string[] = [];
    await withCaches(
      (request) => {
        keys.push(request.url);
        return request.url.endsWith('/og/site.png') ? hit : undefined;
      },
      async (puts) => {
        expect(
          await handleOgImage(new Request('https://example.test/og/site.png'), noAssets, ctx()),
        ).toBe(hit);
        for (const path of ['/og/search.png', '/og/details/trakt/1.png']) {
          const response = await handleOgImage(
            new Request(`https://example.test${path}`),
            noAssets,
            ctx(),
          );
          expect(response.status).toBe(404);
          expect(await response.text()).toBe('Not found');
        }
        expect(keys).toEqual([
          'https://example.test/og/site.png',
          'https://example.test/og/search.png',
          'https://example.test/og/details/trakt/1.png',
          'https://example.test/og-card/details/trakt/1',
        ]);
        expect(puts).toEqual([]);
      },
    );
  }

  {
    const { handleOgImage } = await import('./og-image');
    const originalFetch = globalThis.fetch;
    const cards: Record<string, unknown> = {
      '/og-card/details/tmdb/movie-1': { title: 'Poster', posters: ['https://img.test/p'] },
      '/og-card/details/tmdb/movie-2': {
        title: 'Backdrop',
        posters: [],
        backdrop: 'https://img.test/p',
      },
    };
    let image: () => Response = notFoundImage;
    const signals: unknown[] = [];
    globalThis.fetch = (async (_input: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return image();
    }) as typeof fetch;
    try {
      await withCaches(
        (request) => {
          const card = cards[new URL(request.url).pathname];
          return card ? Response.json(card) : undefined;
        },
        async (puts) => {
          const pending: Promise<unknown>[] = [];
          const render = async (path: string, env: typeof noAssets = noAssets) => {
            const response = await handleOgImage(
              new Request(`https://example.test${path}`),
              env,
              ctx(pending),
            );
            expect(response.status).toBe(200);
            return new Uint8Array(await response.arrayBuffer());
          };

          const site = await render('/og/site.png');
          await Promise.all(pending);
          const [key, stored] = puts[0]!;
          expect(key.url).toBe('https://example.test/og/site.png');
          expect(stored.headers.get('Content-Type')).toBe('image/png');
          expect(stored.headers.get('Cache-Control')).toBe('public, max-age=604800');
          expect(new Uint8Array(await stored.arrayBuffer())).toEqual(site);

          const assetUrls: string[] = [];
          const branded = await render('/og/site.png', {
            ASSETS: {
              fetch: async (request: Request) => {
                assetUrls.push(request.url);
                return new Response(site, { headers: { 'Content-Type': 'image/png' } });
              },
            },
          });
          expect(assetUrls).toEqual(['https://example.test/splash-icon.png']);
          expect(branded).not.toEqual(site);

          const as = (type: string | null) => () =>
            new Response(site, { headers: type ? { 'Content-Type': type } : {} });
          for (const path of ['/og/details/tmdb/movie-1.png', '/og/details/tmdb/movie-2.png']) {
            image = notFoundImage;
            const missing = await render(path);
            image = as('image/png');
            const shown = await render(path);
            expect(shown).not.toEqual(missing);
            image = as('image/png; charset=binary');
            expect(await render(path)).toEqual(shown);
            for (const unusable of [
              as('text/html'),
              as(null),
              () => new Response(site, { status: 500, headers: { 'Content-Type': 'image/png' } }),
              () => {
                throw new Error('offline');
              },
            ]) {
              image = unusable;
              expect(await render(path)).toEqual(missing);
            }
          }
          expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});
