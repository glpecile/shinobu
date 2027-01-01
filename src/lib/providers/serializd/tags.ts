import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serializdRoutes } from '@/lib/http/worker-api/serializd';
import { ProviderAuthError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { SerializdDeps } from './deps';
import { decodeSerializdJson, serializdHttp } from './http';

const UserTags = Schema.Struct({
  tags: Schema.Array(Schema.Struct({ name: Schema.String, count: Schema.Number })),
});

/** The tags the member already uses, most-used first. */
export const getSerializdUserTags = Effect.fn('serializd.getUserTags')(function* (
  deps: SerializdDeps,
) {
  const username = deps.session?.username;
  if (username == null || username === '')
    return yield* new ProviderAuthError({ provider: Provider.Serializd, refreshFailed: true });
  const raw = yield* serializdHttp(deps, serializdRoutes.userTags.request(username));
  return (yield* decodeSerializdJson(UserTags, 'unrecognized user tags')(raw)).tags;
});
