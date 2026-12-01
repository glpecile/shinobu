const LOCK_FILE = 'skills-lock.json';

interface SkillsLock {
  skills?: Record<string, { source?: string } | null>;
}

async function readArgentSkills(): Promise<string[]> {
  const lock = JSON.parse(await Bun.file(LOCK_FILE).text()) as SkillsLock;
  if (
    !lock ||
    typeof lock !== 'object' ||
    !lock.skills ||
    typeof lock.skills !== 'object' ||
    Array.isArray(lock.skills)
  ) {
    throw new Error(`Invalid ${LOCK_FILE}: missing "skills" object`);
  }

  return Object.entries(lock.skills)
    .filter(([name, entry]) => name.startsWith('argent-') || entry?.source === 'software-mansion/argent')
    .map(([name]) => name);
}

function run(cmd: string[]): void {
  const result = Bun.spawnSync(cmd, {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) {
    process.exit(result.exitCode || 1);
  }
}

const keep = new Set(await readArgentSkills());
run(['argent', 'update', '-y']);
const drop = (await readArgentSkills()).filter((name) => !keep.has(name));
if (drop.length > 0) {
  run(['bunx', 'skills', 'remove', '-y', ...drop]);
}
