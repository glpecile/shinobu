import { ScrollViewStyleReset, useServerDocumentContext } from 'expo-router/html';

import { SHINOBU_WEB_DOMAIN, SITE_DESCRIPTION } from '@/lib/config';
import { fontFaceCss, preloadedFonts } from '@/lib/fonts/web-faces';

const homeScreenLinks = [
  ['manifest', '/manifest.webmanifest'],
  ['apple-touch-icon', '/apple-touch-icon.png'],
] as const;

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

        {/* What every exported page starts with. `Head` takes over `data-rh` tags after hydration. */}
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
          <img
            data-boot-mark=""
            // Lives in public/ because +html.tsx assets aren't bundled.
            src="/splash-icon.png"
            width={200}
            height={200}
            alt=""
          />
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
