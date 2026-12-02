import { join } from 'node:path';

const HYDRATE_TRUE = '__EXPO_ROUTER_HYDRATE__=true;';
const HYDRATE_FALSE = '__EXPO_ROUTER_HYDRATE__=false;';
const HYDRATE_BARE_PATH = '__EXPO_ROUTER_HYDRATE__=!location.search;';

export async function postExportWeb(dir: string): Promise<void> {
  const notFoundPath = join(dir, '+not-found.html');
  const notFoundHtml = await Bun.file(notFoundPath).text();
  if (!notFoundHtml.includes(HYDRATE_TRUE)) {
    throw new Error(`Expected ${HYDRATE_TRUE} in ${notFoundPath}`);
  }
  await Bun.write(join(dir, '404.html'), notFoundHtml.replaceAll(HYDRATE_TRUE, HYDRATE_FALSE));

  let indexPatched = false;
  for await (const relPath of new Bun.Glob('**/*.html').scan(dir)) {
    const filePath = join(dir, relPath);
    const html = await Bun.file(filePath).text();
    const updated = html.replaceAll(HYDRATE_TRUE, HYDRATE_BARE_PATH);
    if (updated !== html) {
      await Bun.write(filePath, updated);
    }
    if (relPath === 'index.html' && updated.includes(HYDRATE_BARE_PATH)) {
      indexPatched = true;
    }
  }

  if (!indexPatched) {
    throw new Error(`Expected ${HYDRATE_BARE_PATH} in ${join(dir, 'index.html')}`);
  }
}

if (import.meta.main) {
  await postExportWeb(process.argv[2] ?? 'dist');
}
