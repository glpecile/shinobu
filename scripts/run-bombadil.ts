import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({
  options: {
    spec: { type: 'string', default: 'tests/bombadil/shinobu.ts' },
    route: { type: 'string', default: '/' },
    url: { type: 'string' },
    'time-limit': { type: 'string', default: '60s' },
    headed: { type: 'boolean', default: false },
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

const server =
  options.url == null
    ? await startServer(DEV_ONLY_ROUTES.some((prefix) => options.route.startsWith(prefix)))
    : null;

try {
  const targetUrl = new URL(options.route, options.url ?? server!.origin).toString();
  const cmd = ['bombadil', 'browser', 'test', '--exit-on-violation'];
  if (!options.headed) cmd.push('--headless');
  cmd.push('--time-limit', options['time-limit'], targetUrl, resolve(options.spec));

  console.log(`Running Bombadil against ${targetUrl}`);
  const proc = Bun.spawn(cmd, { stdio: ['inherit', 'inherit', 'inherit'] });
  process.exitCode = await proc.exited;
} finally {
  server?.stop();
}
