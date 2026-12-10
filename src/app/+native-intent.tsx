import { mediaLinkRoute } from '@/lib/media-link';
import { routes } from '@/lib/routes';

const OAUTH_RETURN = /^shinobu:\/\/redirect(?:[/?#]|$)/i;

/**
 * A live OAuth return stays on the current screen. A cold start opens
 * `/redirect`, which falls back to Settings.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (!initial && OAUTH_RETURN.test(path)) return '';
  const route = mediaLinkRoute(path);
  if (route != null) return route;
  if (/^https?:/i.test(path) || /^shinobu:\/\/open(?:[/?#]|$)/i.test(path)) return routes.home;
  return path;
}
