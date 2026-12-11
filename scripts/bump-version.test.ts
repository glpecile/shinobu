import { expect, test } from 'bun:test';

import { bumpVersion } from './bump-version';

test('bumpVersion raises the version and versionCode, and refuses invalid or unchanged versions', async () => {
  {
    const next = bumpVersion({ version: '0.1.0', versionCode: 1 }, 'patch');
    expect(next).toEqual({ version: '0.1.1', versionCode: 2 });
  }

  {
    const next = bumpVersion({ version: '0.1.5', versionCode: 3 }, 'minor');
    expect(next).toEqual({ version: '0.2.0', versionCode: 4 });
  }

  {
    const next = bumpVersion({ version: '0.1.5', versionCode: 3 }, 'major');
    expect(next).toEqual({ version: '1.0.0', versionCode: 4 });
  }

  {
    const next = bumpVersion({ version: '0.1.0', versionCode: 1 }, '1.0.0');
    expect(next).toEqual({ version: '1.0.0', versionCode: 2 });
  }

  expect(() => bumpVersion({ version: '0.1.0', versionCode: 1 }, 'nonsense')).toThrow();
  expect(() => bumpVersion({ version: '0.1.0', versionCode: 1 }, '1.0')).toThrow();

  expect(() => bumpVersion({ version: '0.1.0', versionCode: 1 }, '0.1.0')).toThrow();
});
