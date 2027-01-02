import * as Effect from 'effect/Effect';

import {
  SIMKL_PUBLIC_ID_PATH,
  simklPublicIdParams,
  simklRedirectId,
  simklRedirectUrl,
} from '@/lib/http/worker-api/simkl';
import {
  ProviderDecodeError,
  ProviderNetworkError,
  ProviderRateLimitError,
  responseFailure,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { SimklDeps } from './deps';
import type { SimklLookupParams } from './reads';

export function lookupPublicSimklId(deps: SimklDeps, params: SimklLookupParams) {
  return Effect.gen(function* () {
    if (params.simkl != null) return params.simkl;
    const query = simklPublicIdParams(params);
    if (query == null) return null;
    const viaWorker = deps.publicIdRoute === 'worker';
    query.set('client_id', deps.clientId);
    const url = viaWorker
      ? `${SIMKL_PUBLIC_ID_PATH}?${query.toString()}`
      : simklRedirectUrl(deps.clientId, query);
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        deps.fetch(url, {
          method: viaWorker ? 'GET' : 'HEAD',
          redirect: 'manual',
          credentials: 'omit',
          signal,
        }),
      catch: (cause) => new ProviderNetworkError({ provider: Provider.Simkl, cause }),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      return yield* new ProviderRateLimitError({
        provider: Provider.Simkl,
        ...(seconds > 0 && Number.isFinite(seconds) ? { retryAfterMs: seconds * 1000 } : {}),
      });
    }
    if (!viaWorker && response.status === 301)
      return simklRedirectId(response.headers.get('Location'));
    if (!response.ok || !viaWorker) {
      return yield* responseFailure({
        provider: Provider.Simkl,
        status: response.status,
        cause: new Error('Simkl public id lookup failed'),
      });
    }
    return yield* Effect.tryPromise({
      try: async () => {
        const body: unknown = await response.json();
        if (body != null && typeof body === 'object' && 'simklId' in body) {
          const id = body.simklId;
          if (id === null || (typeof id === 'number' && Number.isSafeInteger(id) && id > 0))
            return id;
        }
        throw new Error('Invalid Simkl public id');
      },
      catch: () =>
        new ProviderDecodeError({ provider: Provider.Simkl, detail: 'Invalid public id response' }),
    });
  });
}
