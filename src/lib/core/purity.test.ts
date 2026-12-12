import { expect, test } from 'bun:test';
import { dirname, join, relative } from 'node:path';

const SRC = join(import.meta.dir, '../..');
const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
};

const core = [...new Bun.Glob('**/*.ts').scanSync({ cwd: import.meta.dir, absolute: true })].filter(
  (path) => !path.endsWith('.test.ts'),
);

/** Every package and app module that the core loads, directly or through another module. */
async function outsideImports(replaced: Record<string, string> = {}): Promise<string[]> {
  const seen = new Set(core);
  const outside: string[] = [];
  for (const file of seen) {
    const name = relative(SRC, file);
    if (!name.startsWith('lib/') && !name.startsWith('types/')) outside.push(name);
    if (!/\.tsx?$/.test(file)) continue;
    const source = replaced[name] ?? (await Bun.file(file).text());
    for (const { path } of transpilers[file.endsWith('x') ? 'tsx' : 'ts'].scanImports(source)) {
      if (path.startsWith('@/')) seen.add(Bun.resolveSync(join(SRC, path.slice(2)), SRC));
      else if (path.startsWith('.')) seen.add(Bun.resolveSync(join(dirname(file), path), SRC));
      else if (!path.startsWith('effect/')) outside.push(`${path} in ${name}`);
    }
  }
  return outside;
}

test('the core loads only Effect and lib modules that do the same', async () => {
  expect(core.length).toBeGreaterThan(10);
  expect(await outsideImports()).toEqual([]);
});

test('an import of React Native or app state behind a lib module is found', async () => {
  const found = await outsideImports({
    'lib/providers/simkl/reads.ts':
      "import { Platform } from 'react-native'; import { appEnv } from '@/state/env'; appEnv(Platform);",
  });
  expect(found).toContain('react-native in lib/providers/simkl/reads.ts');
  expect(found).toContain('state/env.ts');
});
