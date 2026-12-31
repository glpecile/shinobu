import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { THEME_COLOR_TOKENS } from './tokens';

const names = (block: string) =>
  [...block.replaceAll(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--color-[a-z0-9-]+):/g)].map(
    (m) => m[1],
  );

test('the typed tokens are the ones global.css declares in both themes', () => {
  const css = readFileSync(new URL('../../global.css', import.meta.url), 'utf8');
  const [light, dark] = css.split('@variant dark');
  expect(names(dark)).toEqual([...THEME_COLOR_TOKENS]);
  expect([...names(light)].sort()).toEqual([...THEME_COLOR_TOKENS].sort());
});

test('accent text keeps 4.5:1 on background and surface in both themes', () => {
  const css = readFileSync(new URL('../../global.css', import.meta.url), 'utf8');
  for (const block of css.split('@variant dark')) {
    const luminance = (token: string) => {
      const hex = block.match(new RegExp(`--color-${token}: #([0-9a-f]{6});`))![1];
      const [r, g, b] = [0, 2, 4].map((at) => {
        const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const under of ['background', 'surface']) {
      const [dim, bright] = [luminance('accent-text'), luminance(under)].sort((a, b) => a - b);
      expect((bright + 0.05) / (dim + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});
