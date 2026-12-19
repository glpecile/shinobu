import { SHINOBU_WEB_DOMAIN } from '@/lib/config';
import { routes } from '@/lib/routes';
import type { MediaType } from '@/types/media';

/** In an iOS Home Screen web app, the URL that opens `item`'s log sheet in full Safari, where userscripts run. Otherwise null. */
export function safariDetailsUrl(item: { id: string; type: MediaType }): string | null {
  if (process.env.EXPO_OS !== 'web' || typeof navigator === 'undefined') return null;
  if ((navigator as Navigator & { standalone?: boolean }).standalone !== true) return null;
  return `x-safari-${SHINOBU_WEB_DOMAIN}${routes.details(item.id, item.type)}?log=1`;
}
