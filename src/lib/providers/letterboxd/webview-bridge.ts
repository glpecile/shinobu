import { LETTERBOXD_BASE_URL } from './config';
import { listCreateScript, listMembershipScript, listRenameScript } from './list-editor-scripts';
import type {
  LetterboxdEditWebRequest,
  LetterboxdListCreateRequest,
  LetterboxdListMembershipRequest,
  LetterboxdListRenameRequest,
  LetterboxdListLikeWebRequest,
  LetterboxdWatchlistWebRequest,
  LetterboxdWebRequest,
  LetterboxdWebResponse,
} from './deps';

/**
 * Run native writes in the authenticated WebView. Replayed cookies do not authenticate Nitro
 * Fetch. Use document-start injection because imperative evaluateJavaScript crashes WebKit on
 * iOS.
 */

/** Page-load transport exposed by the mounted React bridge. Each write gets
 * its own page, so concurrent writes (a log and its derived watchlist removal)
 * never navigate each other away; `unloadPage` frees it once the write settles. */
export interface LetterboxdWebViewHandle {
  loadPage(id: string, path: string, script: string): void;
  unloadPage(id: string): void;
  showPage(url: string): void;
}

interface Pending {
  resolve: (response: LetterboxdWebResponse) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

// The budget includes loading the full Letterboxd page before sending the write.
const WRITE_TIMEOUT_MS = 60_000;

let webView: LetterboxdWebViewHandle | null = null;
let counter = 0;
const pending = new Map<string, Pending>();

/** Registered by the mounted bridge component; `null` on disconnect/unmount. */
export function registerLetterboxdWebView(ref: LetterboxdWebViewHandle | null): void {
  webView = ref;
  if (ref == null) {
    // Fail any in-flight writes rather than let them hang to timeout.
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Letterboxd WebView unmounted'));
      pending.delete(id);
    }
  }
}

/**
 * Shows a Letterboxd page in a visible WebView with the write session's cookies.
 * False when the URL is not on Letterboxd or no WebView is mounted.
 */
export function showLetterboxdPage(url: string): boolean {
  if (webView == null) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== LETTERBOXD_BASE_URL) return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  webView.showPage(parsed.href);
  return true;
}

/** Wired to `onMessage`; resolves the matching pending write. Ignores any
 * message that isn't one of ours (the page posts its own messages too). */
export function handleLetterboxdMessage(data: string): void {
  let message: { id?: unknown; status?: unknown; body?: unknown };
  try {
    message = JSON.parse(data) as typeof message;
  } catch {
    return;
  }
  if (typeof message.id !== 'string') return;
  const entry = pending.get(message.id);
  if (entry == null) return;
  pending.delete(message.id);
  clearTimeout(entry.timer);
  const status = typeof message.status === 'number' ? message.status : 0;
  const body = typeof message.body === 'string' ? message.body : '';
  entry.resolve({ status, body });
}

/**
 * Relays a write script's fetch outcome. Cloudflare can challenge the in-page
 * AJAX call even after the film page itself loaded; that answer is a 403 HTML
 * page, not a session rejection, so it gets its own `challenge` marker.
 */
const RELAY = `function relay(r){
      if (r.headers.get('cf-mitigated') === 'challenge') { post({ status: 0, body: 'challenge' }); return; }
      return r.text().then(function(t){ post({ status: r.status, body: t }); });
    }`;

/**
 * Read the film LID from page metadata and the diary CSRF token from the page global or
 * cookie. Post the result back to the bridge.
 */
function buildSubmitScript(id: string, request: LetterboxdWebRequest): string {
  const body = {
    diaryDetails: { diaryDate: request.viewingDateStr, rewatch: request.rewatch },
    tags: request.tags,
    like: request.liked === true,
  };
  return `(function(){
    var id = ${JSON.stringify(id)};
    function post(o){ o.id = id; try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch(e){} }
    ${RELAY}
    try {
      // The film LID (productionId) the API keys on — read from the page's own meta.
      var lid = '';
      var meta = document.querySelector('meta[name="production:identifier"]');
      if (meta) { try { lid = (JSON.parse(meta.getAttribute('content') || '{}') || {}).lid || ''; } catch (e) {} }
      if (!lid) { post({ status: 0, body: 'no-production-lid' }); return; }
      // The token the site itself submits — falls back to the cookie only if absent.
      var csrf = window.supermodelCSRF;
      if (!csrf) { var m = document.cookie.match(/com\\.xk72\\.webparts\\.csrf=([^;]+)/); csrf = m ? m[1] : ''; }
      var payload = Object.assign({ productionId: lid }, ${JSON.stringify(body)});
      fetch((window.baseURL || '') + '/api/v0/production-log-entries', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-CSRF-TOKEN': csrf },
        body: JSON.stringify(payload)
      }).then(relay).catch(function(e){ post({ status: 0, body: 'fetch-error: ' + String(e) }); });
    } catch (e) { post({ status: 0, body: 'script-error: ' + String(e) }); }
  })();`;
}

/**
 * Watchlist writes use a fresh CSRF token from the metadata endpoint and set the target state
 * by film LID.
 */
function buildWatchlistScript(id: string, request: LetterboxdWatchlistWebRequest): string {
  return `(function(){
    var id = ${JSON.stringify(id)};
    function post(o){ o.id = id; try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch(e){} }
    ${RELAY}
    try {
      var lid = '';
      var meta = document.querySelector('meta[name="production:identifier"]');
      if (meta) { try { lid = (JSON.parse(meta.getAttribute('content') || '{}') || {}).lid || ''; } catch (e) {} }
      if (!lid) { post({ status: 0, body: 'no-production-lid' }); return; }
      fetch((window.baseURL || '') + '/ajax/letterboxd-metadata/', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: ''
      }).then(function(r){
        if (!r.ok) return relay(r);
        return r.json().then(function(metadata){
          var csrf = (metadata && metadata.csrf) || '';
          if (!csrf) { post({ status: 0, body: 'no-csrf' }); return; }
          return fetch((window.baseURL || '') + '/api/v0/me/watchlist/' + lid, {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json; charset=UTF-8', 'x-csrf-token': csrf },
            body: JSON.stringify({ inWatchlist: ${JSON.stringify(request.inWatchlist)} })
          }).then(relay);
        });
      }).catch(function(e){ post({ status: 0, body: 'fetch-error: ' + String(e) }); });
    } catch (e) { post({ status: 0, body: 'script-error: ' + String(e) }); }
  })();`;
}

function buildEditScript(id: string, request: LetterboxdEditWebRequest): string {
  return `(function(){
    var id = ${JSON.stringify(id)};
    var req = ${JSON.stringify(request)};
    function post(o){ o.id = id; try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch(e){} }
    ${RELAY}
    try {
      var base = window.baseURL || '';
      fetch(base + '/viewing/' + req.viewingId + '/json/', { credentials: 'include', headers: { Accept: 'application/json' } })
        .then(function(r){
          if (r.headers.get('cf-mitigated') === 'challenge') { post({ status: 0, body: 'challenge' }); return; }
          return r.text().then(function(t){
            var v = null;
            try { v = r.ok ? JSON.parse(t) : null; } catch (e) {}
            var add = req.addTags || [];
            var remove = req.removeTags || [];
            var tags = v && Array.isArray(v.tags)
              ? v.tags.filter(function(tag){ return remove.indexOf(tag) < 0; }).concat(add.filter(function(tag){ return v.tags.indexOf(tag) < 0; }))
              : null;
            var date = req.diaryDate || (v && v.viewingDate);
            if (!v || typeof v.rewatch !== 'boolean' || (typeof req.liked !== 'boolean' && typeof v.liked !== 'boolean') || !Array.isArray(tags) || tags.some(function(tag){ return typeof tag !== 'string'; }) || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date || '')) { post({ status: 0, body: 'no-viewing' }); return; }
            var lid = typeof v.viewingLid === 'string' && /^[A-Za-z0-9]+$/.test(v.viewingLid) ? v.viewingLid : req.viewingLid;
            var csrf = v.csrf || window.supermodelCSRF;
            if (!csrf) { post({ status: 0, body: 'no-csrf' }); return; }
            return fetch(base + '/api/v0/production-log-entry/' + lid, {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json', 'X-CSRF-TOKEN': csrf },
              body: JSON.stringify({
                diaryDetails: { diaryDate: date, rewatch: v.rewatch },
                tags: tags,
                like: typeof req.liked === 'boolean' ? req.liked : v.liked
              })
            }).then(relay);
          });
        }).catch(function(e){ post({ status: 0, body: 'fetch-error: ' + String(e) }); });
    } catch (e) { post({ status: 0, body: 'script-error: ' + String(e) }); }
  })();`;
}

/**
 * A film page has everything its writes need once `<head>` is parsed: the LID
 * meta closes the head, after the inline script that sets `supermodelCSRF`.
 */
const FILM_HEAD_PARSED = `document.querySelector('meta[name="production:identifier"]')`;

/**
 * Native writes load the target page with a document-start script that runs
 * the write at DOMContentLoaded, or as soon as `ready` (a JS expression) holds,
 * and then stops the rest of the page from loading. Waiting for the whole page
 * took ~40 s on a 3G-like link, versus ~7 s for a film write that starts after
 * `<head>` and stops the page's ads and images.
 * Outcome arrives via postMessage → `handleLetterboxdMessage`. Rejects if no
 * WebView is mounted (web / not connected) so the adapter surfaces a
 * dead-session error rather than hanging.
 */
function runInPage(
  path: string,
  buildScript: (id: string) => string,
  ready?: string,
): Promise<LetterboxdWebResponse> {
  const ref = webView;
  if (ref == null) {
    return Promise.reject(new Error('Letterboxd WebView is not mounted'));
  }
  const id = `lb-${(counter += 1)}-${Date.now()}`;
  const response = new Promise<LetterboxdWebResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Letterboxd WebView write timed out'));
    }, WRITE_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });

    const fail = (error: unknown) => {
      const entry = pending.get(id);
      if (entry == null) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      reject(error);
    };

    try {
      // Document-start injection runs again on navigation/reload, and `start`
      // can fire from both triggers. Consume the request in tab-local storage
      // before writing so it can never log twice. A Cloudflare challenge page
      // reloads into the real page once it passes, so it must not consume it.
      ref.loadPage(
        id,
        path,
        `(function(){
        if (window.location.origin !== 'https://letterboxd.com') return;
        var key = ${JSON.stringify(id)};
        function start() {
          if (window._cf_chl_opt || sessionStorage.getItem(key)) return;
          sessionStorage.setItem(key, 'sent');
          ${ready != null ? 'window.stop();' : ''}
          ${buildScript(id)}
        }
        if (document.readyState !== 'loading') return start();
        document.addEventListener('DOMContentLoaded', start);
        ${
          ready != null
            ? `var observer = new MutationObserver(function(){
          if (${ready}) { observer.disconnect(); start(); }
        });
        observer.observe(document, { childList: true, subtree: true });`
            : ''
        }
      })();`,
      );
    } catch (error) {
      fail(error);
    }
  });
  return response.finally(() => ref.unloadPage(id));
}

/**
 * Load the authenticated film page and POST the diary entry once its head is parsed.
 */
export function letterboxdWebFetch(request: LetterboxdWebRequest): Promise<LetterboxdWebResponse> {
  return runInPage(request.filmPath, (id) => buildSubmitScript(id, request), FILM_HEAD_PARSED);
}

/** Load the film page and edit the diary entry once its head is parsed. */
export function letterboxdEditWebFetch(
  request: LetterboxdEditWebRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(request.filmPath, (id) => buildEditScript(id, request), FILM_HEAD_PARSED);
}

export function getLetterboxdEditWebFetch(): typeof letterboxdEditWebFetch | undefined {
  return webView != null ? letterboxdEditWebFetch : undefined;
}

/**
 * Run a watchlist state set inside the authenticated WebView (plan 0033 R3):
 * same runner as the diary write, this verb's script.
 */
export function letterboxdWatchlistWebFetch(
  request: LetterboxdWatchlistWebRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(request.filmPath, (id) => buildWatchlistScript(id, request), FILM_HEAD_PARSED);
}

/** Uses the site's declarative like form; captcha-required likes stay on Letterboxd. */
export function letterboxdListLikeWebFetch(
  request: LetterboxdListLikeWebRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(
    request.listPath,
    (id) => `(function(){
    function post(status, body){ window.ReactNativeWebView.postMessage(JSON.stringify({ id: ${JSON.stringify(id)}, status: status, body: body })); }
    try {
      if (!window.person || !window.person.loggedIn || window.person.username.toLowerCase() !== ${JSON.stringify(request.username.toLowerCase())}) throw new Error('Reconnect Letterboxd. Nothing was sent.');
      if (window.location.pathname !== ${JSON.stringify(request.listPath)}) throw new Error('Letterboxd opened a different list. Nothing was sent.');
      var panel = document.querySelector('#userpanel[data-list-identifier]');
      var list = JSON.parse(panel && panel.getAttribute('data-list-identifier') || 'null');
      if (!list || list.type !== 'list' || !/^filmlist:[1-9][0-9]*$/.test(list.uid)) throw new Error('No Letterboxd list ID found. Nothing was sent.');
      if (panel.getAttribute('data-owner').toLowerCase() === window.person.username.toLowerCase()) throw new Error('You cannot like your own list. Nothing was sent.');
      if (${JSON.stringify(request.liked)} && !window.person.trusted) throw new Error('Like this list on Letterboxd to complete its verification. Nothing was sent.');
      if (!window.supermodelCSRF) throw new Error('Missing page CSRF token. Nothing was sent.');
      var body = new URLSearchParams({ liked: ${JSON.stringify(String(request.liked))}, __csrf: window.supermodelCSRF });
      fetch('/s/' + list.uid + '/like/', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() })
        .then(function(r){ return r.text().then(function(t){ post(r.status, t); }); })
        .catch(function(e){ post(0, String(e)); });
    } catch(e) { post(0, e.message); }
  })();`,
  );
}

export function getLetterboxdListLikeWebFetch(): typeof letterboxdListLikeWebFetch | undefined {
  return webView != null ? letterboxdListLikeWebFetch : undefined;
}

/** The transport for `letterboxdDeps`, or `undefined` when no WebView is
 * mounted (web / disconnected) so writes fail cleanly as read-only. */
export function getLetterboxdWebFetch(): typeof letterboxdWebFetch | undefined {
  return webView != null ? letterboxdWebFetch : undefined;
}

/** The watchlist transport, under the same availability rule as `getLetterboxdWebFetch`. */
export function getLetterboxdWatchlistWebFetch(): typeof letterboxdWatchlistWebFetch | undefined {
  return webView != null ? letterboxdWatchlistWebFetch : undefined;
}

/** Test seam: reset the module singleton between cases. */
export function resetLetterboxdWebViewBridge(): void {
  webView = null;
  counter = 0;
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
}

export function letterboxdListMembershipFetch(
  request: LetterboxdListMembershipRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(
    request.listPath + 'edit/',
    (id) => `
    function finish(status, body) { window.ReactNativeWebView.postMessage(JSON.stringify({ id: ${JSON.stringify(id)}, status: status, body: body })); }
    ${listMembershipScript(request)}.then(function(receipt){ finish(200, JSON.stringify(receipt)); }, function(error){ finish(0, error.message); });
  `,
  );
}

export function getLetterboxdListMembershipFetch():
  typeof letterboxdListMembershipFetch | undefined {
  return webView != null ? letterboxdListMembershipFetch : undefined;
}

export function letterboxdListCreateFetch(
  request: LetterboxdListCreateRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(
    '/list/new/',
    (id) => `
    function finish(status, body) { window.ReactNativeWebView.postMessage(JSON.stringify({ id: ${JSON.stringify(id)}, status: status, body: body })); }
    ${listCreateScript(request)}.then(function(receipt){ finish(200, JSON.stringify(receipt)); }, function(error){ finish(0, error.message); });
  `,
  );
}

export function getLetterboxdListCreateFetch(): typeof letterboxdListCreateFetch | undefined {
  return webView != null ? letterboxdListCreateFetch : undefined;
}

export function letterboxdListRenameFetch(
  request: LetterboxdListRenameRequest,
): Promise<LetterboxdWebResponse> {
  return runInPage(
    request.listPath + 'edit/',
    (id) => `
    function finish(status, body) { window.ReactNativeWebView.postMessage(JSON.stringify({ id: ${JSON.stringify(id)}, status: status, body: body })); }
    ${listRenameScript(request)}.then(function(receipt){ finish(200, JSON.stringify(receipt)); }, function(error){ finish(0, error.message); });
  `,
  );
}

export function getLetterboxdListRenameFetch(): typeof letterboxdListRenameFetch | undefined {
  return webView != null ? letterboxdListRenameFetch : undefined;
}
