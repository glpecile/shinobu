import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { injectFixtures } from './fixture-export.ts';
import { postExportWeb } from './post-export-web.ts';

const { values: options } = parseArgs({
  options: {
    spec: { type: 'string', default: 'tests/bombadil/shinobu.ts' },
    route: { type: 'string', default: '/' },
    url: { type: 'string' },
    'time-limit': { type: 'string', default: '60s' },
    headed: { type: 'boolean', default: false },
    fixtures: { type: 'boolean', default: false },
  },
});

const DEV_ONLY_ROUTES = ['/up-next-demo', '/coming-soon-demo'];

function pickFreePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const { port } = probe;
  void probe.stop(true);
  if (port == null) throw new Error('Could not allocate a free TCP port.');
  return port;
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
      if (response.ok) return;
    } catch {}
    await Bun.sleep(500);
  }
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs / 1000}s.`);
}

/**
 * Serves the app on a free port: the Expo dev server for dev-only routes, or
 * a fresh `build:web` export through `wrangler dev`, with the Worker's routing
 * and `/api/*` proxies. Resolves once the page's scripts load, so a cold Metro
 * compile doesn't count against the boot splash.
 */
async function startServer(dev: boolean): Promise<{ origin: string; stop: () => void }> {
  if (!dev) {
    const build = Bun.spawn(['bun', 'run', 'build:web'], {
      stdio: ['inherit', 'inherit', 'inherit'],
    });
    if ((await build.exited) !== 0) throw new Error('build:web failed.');
  }
  const port = String(pickFreePort());
  const cmd = dev
    ? ['expo', 'start', '--web', '--port', port]
    : ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', port];
  const origin = `http://127.0.0.1:${port}`;
  console.log(`Starting ${cmd[0]} on ${origin}...`);

  const child = Bun.spawn(cmd, {
    env: { ...process.env, CI: '1', BROWSER: 'none' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const stop = () => child.kill('SIGTERM');
  try {
    await waitForServer(origin, 90_000);
    const html = await (await fetch(origin)).text();
    for (const [, src] of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
      await fetch(new URL(src!.replaceAll('&amp;', '&'), origin));
    }
    return { origin, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

function bombadilArgs(targetUrl: string, spec: string): string[] {
  const args = ['browser', 'test', '--exit-on-violation'];
  if (!options.headed) args.push('--headless');
  args.push('--time-limit', options['time-limit'], targetUrl, resolve(spec));
  return args;
}

async function runBombadil(targetUrl: string, spec: string): Promise<number> {
  console.log(`Running Bombadil against ${targetUrl}`);
  return Bun.spawn(['bombadil', ...bombadilArgs(targetUrl, spec)], {
    stdio: ['inherit', 'inherit', 'inherit'],
  }).exited;
}

async function runSweep(dir: string, targetUrl: string, spec: string): Promise<boolean> {
  const binary = `node_modules/@antithesishq/bombadil/binaries/bombadil-${process.platform}-${process.arch}`;
  const args = [
    ...bombadilArgs(targetUrl, spec),
    // Scripts instrumented for coverage in four browsers at once exhaust macOS socket buffers.
    '--instrument-javascript=',
    // The default trace names collide when four start at once.
    '--output-path',
    join(dir, basename(spec, '.ts')),
  ];
  const proc = Bun.spawn([binary, ...args], { stdout: 'pipe', stderr: 'pipe' });
  let output = '';
  let finished = false;
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk, { stream: true });
      if (!finished && output.includes('sweepDone()')) {
        finished = true;
        proc.kill('SIGINT');
      }
    }
  };
  await Promise.all([read(proc.stdout), read(proc.stderr)]);
  await proc.exited;
  const passed = finished && !output.includes('was violated');
  console.log(`${passed ? 'PASS' : 'FAIL'} ${spec}`);
  if (!passed) console.log(output.replaceAll(/^\d\d:\d\d\.\d{3} .*\n/gm, ''));
  return passed;
}

const FIXTURE_ENV = {
  EXPO_PUBLIC_TMDB_TOKEN: 'x',
  EXPO_PUBLIC_SIMKL_CLIENT_ID: 'x',
  EXPO_PUBLIC_ANILIST_CLIENT_ID: 'x',
  EXPO_PUBLIC_HARDCOVER_CLIENT_ID: 'x',
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function serveFixtures(dir: string, hostname: string) {
  const root = resolve(dir);
  const fallback = join(root, '404.html');
  return Bun.serve({
    hostname,
    port: 0,
    async fetch(request) {
      let pathname: string;
      try {
        pathname = decodeURIComponent(new URL(request.url).pathname);
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      const trimmed = pathname.replace(/^\/+|\/+$/g, '');
      const base = resolve(root, trimmed);
      if (base !== root && !base.startsWith(`${root}${sep}`)) {
        return new Response('Forbidden', { status: 403 });
      }
      const candidates =
        base !== root
          ? [base, `${base}.html`, join(base, 'index.html')]
          : [join(root, 'index.html')];
      for (const candidate of candidates) {
        if (await isFile(candidate)) return new Response(Bun.file(candidate));
      }
      if (pathname.startsWith('/_expo/') || /\.[a-z0-9]+$/i.test(trimmed)) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(Bun.file(fallback));
    },
  });
}

async function runWithFixtures(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'shinobu-bombadil-'));
  let visitorServer: ReturnType<typeof serveFixtures> | undefined;
  let memberServer: ReturnType<typeof serveFixtures> | undefined;
  try {
    const exportCmd = ['expo', 'export', '--platform', 'web', '--output-dir', dir];
    const exported = Bun.spawn(exportCmd, {
      env: { ...process.env, ...FIXTURE_ENV },
      stdio: ['inherit', 'ignore', 'inherit'],
    });
    if ((await exported.exited) !== 0) throw new Error('expo export failed.');
    await postExportWeb(dir);
    await injectFixtures(dir);

    visitorServer = serveFixtures(dir, '127.0.0.1');
    memberServer = serveFixtures(dir, 'localhost');
    const visitor = `http://127.0.0.1:${visitorServer.port}`;
    const member = `http://localhost:${memberServer.port}`;
    const passes = await Promise.all([
      runSweep(dir, `${visitor}/`, 'tests/bombadil/sweep-visitor.ts'),
      runSweep(dir, `${visitor}/details/tmdb/tv-1396`, 'tests/bombadil/sweep-catalogue.ts'),
      runSweep(dir, `${member}/`, 'tests/bombadil/sweep-member.ts'),
      runSweep(dir, `${member}/lists/letterboxd`, 'tests/bombadil/sweep-lists.ts'),
    ]);
    process.exitCode = passes.every(Boolean) ? 0 : 1;
  } finally {
    void visitorServer?.stop(true);
    void memberServer?.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}

if (options.fixtures) {
  await runWithFixtures();
} else {
  const server =
    options.url == null
      ? await startServer(DEV_ONLY_ROUTES.some((prefix) => options.route.startsWith(prefix)))
      : null;

  try {
    const targetUrl = new URL(options.route, options.url ?? server!.origin).toString();
    process.exitCode = await runBombadil(targetUrl, options.spec);
  } finally {
    server?.stop();
  }
}
