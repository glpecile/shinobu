import { join } from 'node:path';

const SCRIPT_TAG = '<script src="/__fixtures.js"></script>';

/** Adds the fixture script to an exported web app, ahead of every page's own scripts. */
export async function injectFixtures(dir: string): Promise<void> {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, '../tests/bombadil/fixtures/index.ts')],
    target: 'browser',
    format: 'iife',
  });
  if (!build.success) throw new Error(`Fixture build failed:\n${build.logs.join('\n')}`);
  await Bun.write(join(dir, '__fixtures.js'), build.outputs[0]!);

  for await (const relPath of new Bun.Glob('**/*.html').scan(dir)) {
    const filePath = join(dir, relPath);
    const html = await Bun.file(filePath).text();
    const head = /<head\b[^>]*>/.exec(html);
    if (head == null) throw new Error(`No <head> in ${filePath}`);
    const end = head.index + head[0].length;
    await Bun.write(filePath, html.slice(0, end) + SCRIPT_TAG + html.slice(end));
  }
}
