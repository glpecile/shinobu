import { routeApiRequest } from './api';
import { withPageMeta, type OgEnv } from './og';
import { handleOgImage, isOgImageRequest } from './og-image';

// Static-assets fallthrough keeps static export intact (docs/solutions/cloudflare-workers-static-web-deploy.md).
export interface Env extends OgEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const apiResponse = routeApiRequest(request, url);
    if (apiResponse != null) return apiResponse;
    if (isOgImageRequest(url)) {
      return handleOgImage(request, env, ctx);
    }
    return withPageMeta(request, await env.ASSETS.fetch(request), env, ctx);
  },
};
