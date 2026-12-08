import * as Semaphore from 'effect/Semaphore';

// Measured 2026-11-08:
// request latency stayed flat from 4 to 12 parallel reads, with no 429s.
export const letterboxdPublicReads = Semaphore.makeUnsafe(8);
