import type { HttpFetch } from '@/lib/http/types';

// Wrapped (not aliased) so fetch keeps its window binding — a bare
// `const f = fetch` throws "Illegal invocation" when called in browsers.
export const httpFetch: HttpFetch = (input, init) => globalThis.fetch(input, init);

export function endLaunchReplay() {}
