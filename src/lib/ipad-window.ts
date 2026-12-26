export interface WindowMetrics {
  standalone: boolean;
  userAgent: string;
  outerWidth: number;
  outerHeight: number;
  screenWidth: number;
  screenHeight: number;
}

const IPAD_MIN_WIDTH = 744;

/** True for an iPadOS 26+ Home Screen app in a floating or tiled window, where the window buttons sit on the page's top left. */
export function hasWindowControls(metrics: WindowMetrics): boolean {
  const { standalone, userAgent, outerWidth, outerHeight, screenWidth, screenHeight } = metrics;
  if (!standalone || Math.min(screenWidth, screenHeight) < IPAD_MIN_WIDTH) return false;
  if (!(Number(/\bVersion\/(\d+)/.exec(userAgent)?.[1]) >= 26)) return false;
  return outerWidth * outerHeight < screenWidth * screenHeight;
}

/** `hasWindowControls` for the current page. */
export function pageHasWindowControls(): boolean {
  return hasWindowControls({
    standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
    userAgent: navigator.userAgent,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
  });
}

export function subscribeWindowResize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}
