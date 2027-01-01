import { ScrollViewStyleReset, useServerDocumentContext } from 'expo-router/html';

import { SHINOBU_WEB_DOMAIN, SITE_DESCRIPTION } from '@/lib/config';
import { fontFaceCss, preloadedFonts } from '@/lib/fonts/web-faces';

const homeScreenLinks = [
  ['manifest', '/manifest.webmanifest'],
  ['apple-touch-icon', '/apple-touch-icon.png'],
] as const;

/** `splash-icon.png` as a path. See assets/brand/README.md. */
const SPLASH_MARK =
  'M155.9 40.5Q152.7 42.3 148.9 44.1Q145.1 45.9 140.6 47Q139.5 55.2 138 65.7Q136.4 76.1 133.9 86.4Q131.4 96.6 126.7 104.4Q123.8 109.4 119.8 112.7Q115.8 116.1 110.5 117.3Q106.9 118.1 102.9 116.3Q98.8 114.6 95 111.6Q90.4 107.6 86.7 102.6Q83 97.5 81.5 93.8Q81.4 93 82.3 92.7Q83 92.3 82.8 91.8L80.8 87.1Q84.8 87.8 89.8 91.3Q94.9 94.8 98.8 97.9Q104.8 97.9 109.2 93.6Q113.6 89.3 116.6 82.6Q119.5 76.3 121.2 68.9Q122.9 61.5 123.7 54.3Q124.4 47.1 123.8 41.6Q118.3 41 111.5 41.7Q104.8 42.5 98.5 43.2Q97.4 43.4 96.4 43.4Q95.4 43.5 94.3 43.7Q95.6 48.8 93.5 53.3Q91.5 57.8 89.6 60.5Q89.1 61.2 88.9 61.5Q93.4 64.1 97.8 66.5Q102.2 68.9 105.4 72.7Q108.5 76.5 108.9 83Q100.8 82.6 95.2 79.8Q89.6 77 83.9 74.5Q81.7 78.6 78.7 84.4Q75.6 90.2 71.7 95.8Q67.7 101.5 62.8 105.3Q58 109.1 52.4 109.4Q49.3 109.1 47.2 107.8Q54 99.3 60.3 89.3Q66.6 79.4 70.4 69.3Q67 66.8 61.8 64.1Q56.5 61.5 51.9 59Q54.5 56 58.3 55.5Q62.1 55.1 66 55.9Q69.8 56.7 72.5 57.4Q74.2 57.9 74.7 58.1Q76.1 56 77.6 52Q79 48 79.8 45.2Q76.9 44.4 74.5 45Q72.2 45.5 70 46.4Q68.6 47 67.2 47.4Q65.9 47.9 64.4 47.9Q61 48 58.8 46.8Q56.5 45.5 54.5 43.9Q52.9 42.8 51.3 41.8Q49.7 40.8 47.7 40.5Q47.5 38 46.1 36.7Q44.6 35.4 44.5 32.6Q56.7 34 71.3 32.9Q85.9 31.8 100.3 30.4Q107.3 29.7 113.9 29Q120.6 28.4 126.9 28.1L127.4 26.1Q137.5 26.8 144.5 30.6Q151.4 34.4 155.9 40.5ZM171.2 158Q171.2 161.1 168.9 162.9Q166.7 164.7 163.9 166.3Q161.1 167.9 159.3 170.4Q147.2 173.1 134.7 173.8Q122 174.4 110.3 172.6Q96 170.3 84.2 163.9Q72.5 157.5 66.2 146.1Q64.3 142.5 62.7 138.1Q61.2 133.7 59.6 129.6Q57.8 125.3 56.4 120.5Q55.1 115.7 53.1 111.2Q59.6 114.1 64.1 118.8Q68.6 123.5 72.2 129.1Q75.8 134.8 79.2 140.6Q82.6 146.3 86.8 151.5Q91.3 153.3 99 154.9Q106.8 156.4 115 156.4Q122.4 156.4 128.8 154.7Q135.2 153 138.4 149Q137.2 144.3 135.1 140.5Q133 136.6 130.5 133.2Q128.2 130.7 126 128Q123.8 125.4 122.9 122.9Q126.9 123.1 129 125Q131.1 126.9 131.2 129.4Q133.8 131.9 138.2 133.4Q142.8 135 147.2 137.3Q149.6 138.6 151.9 140.6Q154.3 142.5 156.4 143.4Q156.8 143.4 157.9 143.4Q159.3 143.3 159.7 143.4Q161.8 144.7 164.5 147.5Q167.2 150.3 169.2 153.2Q171.2 156 171.2 158ZM50.4 166.1Q48.1 169.2 44.8 168.5Q41.6 167.9 38.3 165.4Q34.4 162.3 31.2 157.8Q28.1 153.3 27.2 151Q32 146.9 32.6 140Q33.1 133.2 32.8 125.8Q32.6 122.9 32.5 120.1Q32.4 117.3 32.6 114.6Q39.4 116.4 41.5 122.6Q43.6 128.9 44.1 136.6Q44.5 142.2 44.7 147.8Q45 153.5 46.2 158.3Q47.4 163.1 50.4 166.1ZM172.8 125.4Q168.5 127.6 162.8 126.7Q157.2 125.8 152 123.3Q146.9 120.8 144 118.2Q143.7 117.9 143.7 116.9Q143.7 115.9 143.3 115.7Q139.5 112.5 135.2 110.2Q130.9 108 128.9 104.4Q136.3 102.4 144.5 103.3Q152.7 104.2 159.3 107.8Q164.5 110.7 168.2 115.1Q171.9 119.5 172.8 125.4ZM117.9 137Q117.2 140.7 113 141.3Q108.7 141.8 104.6 140.4Q100.3 138.8 96.8 135.1Q93.2 131.4 90.4 126.9Q87.5 122.4 85.1 119Q88.6 118.4 93.4 119Q98.3 119.7 103.3 121.4Q108.4 123.1 112 125.8Q115 128 116.7 130.7Q118.5 133.5 117.9 137Z';

export default function Root({ children }: { children: React.ReactNode }) {
  const { bodyAttributes, bodyNodes, htmlAttributes, headNodes } = useServerDocumentContext();

  return (
    <html lang="en" {...htmlAttributes}>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        {/* Android browsers otherwise overlay the keyboard on the layout viewport (iOS Safari ignores this). */}
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover, interactive-widget=resizes-content"
        />
        {/* The browser bar matches --color-background; a pinned theme rewrites both (state/prefs/theme.ts). */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a" />

        {/* `data-rh`: `Head` replaces the tag after hydration. */}
        <title>Shinobu</title>
        <meta name="description" content={SITE_DESCRIPTION} data-rh="true" />

        {homeScreenLinks.map(([rel, href]) => (
          <link key={rel} rel={rel} href={href} />
        ))}
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Shinobu" />

        <ScrollViewStyleReset />

        {/* Critical background CSS closes the FOUC window before Uniwind's stylesheet loads. */}
        <style
          dangerouslySetInnerHTML={{
            __html: `
              html {
                /*
                  Without this the document is \`color-scheme: normal\`, i.e.
                  light, so the browser paints its *own* surfaces light however
                  dark the page is: the canvas behind/around the viewport that
                  Firefox for Android shows while a page transition runs (it
                  read as a white → black fade), overscroll, scrollbars and
                  form controls. Declaring both keeps it following
                  prefers-color-scheme rather than pinning either one.
                */
                color-scheme: light dark;
                /* The app scrolls in its own views; a vertical pull past the top would reload the page (Android) or bounce the whole shell (iOS). Vertical only, so trackpad back/forward swipes still work. */
                overscroll-behavior-y: none;
                font-synthesis: none;
              }
              html, body {
                background-color: #0a0a0a;
                color: #0a0a0a;
                -webkit-font-smoothing: antialiased;
                -moz-osx-font-smoothing: grayscale;
              }
              ::selection {
                background-color: color-mix(in srgb, var(--color-accent) 30%, transparent);
              }
              /* A long press on a poster opens its actions sheet; iOS would also open its own image menu. */
              button, [role="button"] {
                -webkit-touch-callout: none;
              }
              /* iOS Safari zooms on a quick second tap, and steppers and toggles take quick taps. Panning and pinch zoom still work. */
              a, button, input, select, textarea, [role="button"] {
                touch-action: manipulation;
              }
              #boot-loader {
                background-color: #0a0a0a;
              }
              @media (prefers-color-scheme: light) {
                html, body {
                  background-color: #ffffff;
                  color: #ffffff;
                }
                #boot-loader {
                  background-color: #ffffff;
                }
              }
              html.dark, html.dark body, html.dark #boot-loader {
                background-color: #0a0a0a;
                color: #0a0a0a;
              }
              html.light, html.light body, html.light #boot-loader {
                background-color: #ffffff;
                color: #ffffff;
              }
            `,
          }}
        />
        {/* Uniwind adopts an existing html theme class on load; MMKV stores web keys as "<id>\<key>". */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                var theme = localStorage.getItem("prefs\\\\theme");
                if (theme === "light" || theme === "dark") {
                  document.documentElement.classList.add(theme);
                  document.documentElement.style.colorScheme = theme;
                  document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) {
                    meta.content = theme === "dark" ? "#0a0a0a" : "#ffffff";
                  });
                }
              } catch (e) {}
            `,
          }}
        />

        {headNodes}

        {preloadedFonts.map((href) => (
          <link key={href} rel="preload" href={href} as="font" type="font/woff2" crossOrigin="" />
        ))}
        <style dangerouslySetInnerHTML={{ __html: fontFaceCss }} />

        <meta property="og:site_name" content="Shinobu" />
        <meta property="og:type" content="website" />
        <meta property="og:description" content={SITE_DESCRIPTION} />
        <meta property="og:image" content={`${SHINOBU_WEB_DOMAIN}/og/site.png`} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
      </head>
      <body {...bodyAttributes}>
        {children}
        {bodyNodes}

        {/* Sibling of #root so React hydration doesn't touch it; covers FOUC until fonts load. */}
        <div
          id="boot-loader"
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <svg data-boot-mark="" width={200} height={200} viewBox="0 0 200 200">
            <path d={SPLASH_MARK} fill="var(--color-accent)" />
          </svg>
        </div>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              function removeBootLoader() {
                var el = document.getElementById("boot-loader");
                if (el) el.remove();
              }
              window.addEventListener("load", function () {
                setTimeout(removeBootLoader, 4000);
              });
              setTimeout(removeBootLoader, 30000);
            `,
          }}
        />
      </body>
    </html>
  );
}
