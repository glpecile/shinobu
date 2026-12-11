import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('lint rejects real waits and unseeded randomness in a test, but accepts an event-loop yield and waits outside tests', async () => {
  {
    const source = `
      await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(() => resolve(1), delay));
      await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      await Bun.sleep(5);
      await Bun.sleep(delay);
      const id = Math.random();
    `;
    expect(lint('no-test-sleep', { 'a.test.ts': source })).toHaveLength(7);
    expect(lint('no-test-sleep', { 'a.test.tsx': source })).toHaveLength(7);
  }

  {
    const yields = `
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve));
      await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
      await Bun.sleep(0);
      jest.advanceTimersByTime(500);
      timers.setTimeout(run, 20);
      Bun[sleep](5);
      Math[random]();
    `;
    expect(lint('no-test-sleep', { 'a.test.ts': yields })).toEqual([]);
    expect(lint('no-test-sleep', { 'a.ts': 'setTimeout(run, 20); Math.random();' })).toEqual([]);
  }
});
