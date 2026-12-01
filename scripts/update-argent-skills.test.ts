import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

const SCRIPT_PATH = resolve(import.meta.dir, 'update-argent-skills.ts');

function runScript(lockBefore: string, lockAfter?: string) {
  const root = mkdtempSync(join(tmpdir(), 'argent-skills-'));
  const binDir = join(root, 'bin');
  const argsFile = join(root, 'bunx-args');
  const afterFile = join(root, 'after.json');

  try {
    writeFileSync(join(root, 'skills-lock.json'), lockBefore);
    if (lockAfter !== undefined) writeFileSync(afterFile, lockAfter);

    mkdirSync(binDir);
    const argentBin = join(binDir, 'argent');
    writeFileSync(
      argentBin,
      `#!/bin/sh\n${lockAfter !== undefined ? `cp "${afterFile}" skills-lock.json\n` : ''}exit 0\n`,
    );
    chmodSync(argentBin, 0o755);

    const bunxBin = join(binDir, 'bunx');
    writeFileSync(bunxBin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n`);
    chmodSync(bunxBin, 0o755);

    const result = Bun.spawnSync([process.execPath, SCRIPT_PATH], {
      cwd: root,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      stdout: 'pipe',
      stderr: 'pipe',
    });

    const bunxArgs = existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trim().split('\n') : [];
    return { exitCode: result.exitCode, bunxArgs };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('update-argent-skills', () => {
  test('prunes only argent skills added during update and keeps existing ones', () => {
    const before = JSON.stringify({
      skills: {
        'argent-lens': { source: 'software-mansion/argent' },
        'argent-custom': { source: 'software-mansion/argent' },
      },
    });
    const after = JSON.stringify({
      skills: {
        'argent-lens': { source: 'software-mansion/argent' },
        'argent-custom': { source: 'software-mansion/argent' },
        'argent-tv-interact': { source: 'software-mansion/argent' },
        'other-skill': { source: 'someone/else' },
      },
    });

    const { exitCode, bunxArgs } = runScript(before, after);
    expect(exitCode).toBe(0);
    expect(bunxArgs).toEqual(['skills', 'remove', '-y', 'argent-tv-interact']);
  });

  test('exits 0 without running skills remove when nothing needs pruning', () => {
    const lock = JSON.stringify({
      skills: { 'argent-lens': { source: 'software-mansion/argent' } },
    });

    const { exitCode, bunxArgs } = runScript(lock, lock);
    expect(exitCode).toBe(0);
    expect(bunxArgs).toEqual([]);
  });

  test('exits non-zero when skills-lock.json is invalid after update', () => {
    const before = JSON.stringify({
      skills: { 'argent-lens': { source: 'software-mansion/argent' } },
    });

    const { exitCode, bunxArgs } = runScript(before, '{not-json');
    expect(exitCode).not.toBe(0);
    expect(bunxArgs).toEqual([]);
  });
});
