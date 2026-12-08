import type { ThemeColorToken } from './tokens';

export type { ThemeColorToken } from './tokens';

/**
 * Return a CSS variable so the browser can resolve theme color after static prerender. CSS
 * variables cannot be used for color math.
 */
export function useThemeColor(token: ThemeColorToken): string | undefined {
  return `var(${token})`;
}
