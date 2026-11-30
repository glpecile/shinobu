import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type MessagePort, parentPort, workerData } from 'node:worker_threads';

// Uniwind's own copy, pinned by it, so lint checks with the Tailwind that builds the app.
import { __unstable__loadDesignSystem } from '@tailwindcss/node';

/** Answers `known-classes`: for each class, whether the theme generates CSS for it. */
const { signal, port, theme } = workerData as {
  signal: Int32Array;
  port: MessagePort;
  theme: string;
};
const design = __unstable__loadDesignSystem(readFileSync(theme, 'utf8'), { base: dirname(theme) });

parentPort?.on('message', async (classes: string[]) => {
  try {
    const system = await design;
    port.postMessage({ known: system.candidatesToCss(classes).map((css) => css != null) });
  } catch (error) {
    port.postMessage({ error: String(error) });
  }
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
