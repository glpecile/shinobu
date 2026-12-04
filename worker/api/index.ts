import { handleFourchanProxy, isFourchanProxyRequest } from './fourchan-proxy';
import { handleLetterboxdProxy, isLetterboxdProxyRequest } from './letterboxd-proxy';
import {
  handleLetterboxdWriteSpike,
  isLetterboxdWriteSpikeRequest,
} from './letterboxd-write-spike';
import { handleRedditProxy, isRedditProxyRequest } from './reddit-proxy';
import { handleSerializdProxy, isSerializdProxyRequest } from './serializd-proxy';

const routes = [
  { matches: isFourchanProxyRequest, handle: handleFourchanProxy },
  { matches: isRedditProxyRequest, handle: handleRedditProxy },
  { matches: isLetterboxdWriteSpikeRequest, handle: handleLetterboxdWriteSpike },
  { matches: isLetterboxdProxyRequest, handle: handleLetterboxdProxy },
  { matches: isSerializdProxyRequest, handle: handleSerializdProxy },
];

export function routeApiRequest(request: Request, url: URL): Promise<Response> | undefined {
  return routes.find(({ matches }) => matches(url))?.handle(request);
}
