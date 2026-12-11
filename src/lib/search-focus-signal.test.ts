import { expect, test } from 'bun:test';

import { emitSearchFocusRequest, onSearchFocusRequest } from './search-focus-signal';

test('a search focus request reaches live subscribers once and a pending one fires only on the first subscribe', async () => {
  {
    let calls = 0;
    const unsubscribe = onSearchFocusRequest(() => {
      calls += 1;
    });

    emitSearchFocusRequest();
    unsubscribe();
    const unsubscribeAgain = onSearchFocusRequest(() => {
      calls += 1;
    });
    unsubscribeAgain();

    expect(calls).toBe(1);
  }

  {
    emitSearchFocusRequest();

    let first = 0;
    const unsubscribeFirst = onSearchFocusRequest(() => {
      first += 1;
    });
    let second = 0;
    const unsubscribeSecond = onSearchFocusRequest(() => {
      second += 1;
    });
    unsubscribeFirst();
    unsubscribeSecond();

    expect(first).toBe(1);
    expect(second).toBe(0);
  }

  {
    let calls = 0;
    const unsubscribe = onSearchFocusRequest(() => {
      calls += 1;
    });
    unsubscribe();

    emitSearchFocusRequest();

    expect(calls).toBe(0);
  }
});
