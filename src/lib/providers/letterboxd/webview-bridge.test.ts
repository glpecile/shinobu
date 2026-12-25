import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import type { LetterboxdWebRequest } from './deps';
import {
  getLetterboxdWebFetch,
  handleLetterboxdMessage,
  letterboxdEditWebFetch,
  letterboxdWebFetch,
  letterboxdWatchlistWebFetch,
  letterboxdListLikeWebFetch,
  letterboxdListCreateFetch,
  letterboxdListMembershipFetch,
  letterboxdListRenameFetch,
  registerLetterboxdWebView,
  resetLetterboxdWebViewBridge,
} from './webview-bridge';

function fakeWebView() {
  const pages: Array<{ id: string; filmPath: string; script: string }> = [];
  return {
    pages,
    ref: {
      loadPage: (id: string, filmPath: string, script: string) => {
        pages.push({ id, filmPath, script });
      },
      unloadPage: (id: string) => {
        pages.splice(
          pages.findIndex((page) => page.id === id),
          1,
        );
      },
      showPage: () => {},
    },
  };
}

const REQUEST: LetterboxdWebRequest = {
  filmPath: '/film/tuner/',
  viewingDateStr: '2026-07-17',
  tags: ['rewatch-night', 'imax'],
  rewatch: false,
  liked: true,
};

afterEach(() => resetLetterboxdWebViewBridge());

describe('Letterboxd page-load write bridge', () => {
  test('writes reject and the transport is absent unless a WebView is mounted', async () => {
    await expect(letterboxdWebFetch(REQUEST)).rejects.toThrow(/not mounted/);
    expect(getLetterboxdWebFetch()).toBeUndefined();
    registerLetterboxdWebView(fakeWebView().ref);
    expect(getLetterboxdWebFetch()).toBe(letterboxdWebFetch);
    const pending = letterboxdWebFetch(REQUEST);
    registerLetterboxdWebView(null);
    await expect(pending).rejects.toThrow(/unmounted/);
  });

  test('diary, watchlist and list-like writes run from the loaded page once, even on reload', async () => {
    for (const verb of ['diary', 'watchlist', 'list-like', 'list-unlike'] as const) {
      const webView = fakeWebView();
      registerLetterboxdWebView(webView.ref);
      const isList = verb === 'list-like' || verb === 'list-unlike';
      const pending = isList
        ? letterboxdListLikeWebFetch({
            listPath: '/jack/list/classics/',
            username: 'gian',
            liked: verb === 'list-like',
          })
        : verb === 'diary'
          ? letterboxdWebFetch(REQUEST)
          : letterboxdWatchlistWebFetch({ filmPath: REQUEST.filmPath, inWatchlist: false });
      const page = webView.pages[0];
      expect(page.filmPath).toBe(isList ? '/jack/list/classics/' : REQUEST.filmPath);

      const dom = new Window({ url: `https://letterboxd.com${page.filmPath}` });
      dom.document.head.innerHTML =
        '<meta name="production:identifier" content=\'{"lid":"pageLid"}\'>';
      dom.document.body.innerHTML =
        '<section id="userpanel" data-owner="jack" data-list-identifier=\'{"type":"list","uid":"filmlist:79356687"}\'></section>';
      const storage = new Map<string, string>();
      const requests: Array<{ url: string; init: RequestInit }> = [];
      const window = {
        location: dom.location,
        _cf_chl_opt: {} as object | undefined,
        stop: () => {},
        supermodelCSRF: 'page-csrf',
        person: { loggedIn: true, username: 'gian', trusted: true },
        ReactNativeWebView: { postMessage: handleLetterboxdMessage },
      };
      const fetch = async (url: string, init: RequestInit) => {
        requests.push({ url, init });
        if (url === '/ajax/letterboxd-metadata/') return Response.json({ csrf: 'page-csrf' });
        return new Response('{"logEntry":{"id":"saved"}}', { status: 200 });
      };
      const run = new Function('window', 'document', 'sessionStorage', 'fetch', page.script);
      const sessionStorage = {
        getItem: (key: string) => storage.get(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      };
      run(window, dom.document, sessionStorage, fetch);
      expect(requests).toHaveLength(0);
      expect(storage.size).toBe(0);
      // oxlint-disable-next-line no-underscore-dangle -- Cloudflare owns this challenge flag.
      window._cf_chl_opt = undefined;
      run(window, dom.document, sessionStorage, fetch);
      expect(await pending).toEqual({ status: 200, body: '{"logEntry":{"id":"saved"}}' });
      // A different document models a reload, not just another call in one page.
      const reloaded = new Window({ url: dom.location.href });
      reloaded.document.head.innerHTML = dom.document.head.innerHTML;
      reloaded.document.body.innerHTML = dom.document.body.innerHTML;
      run(window, reloaded.document, sessionStorage, fetch);
      expect(requests).toHaveLength(verb === 'watchlist' ? 2 : 1);
      const write = requests[requests.length - 1];
      expect(write.url).toBe(
        isList
          ? '/s/filmlist:79356687/like/'
          : verb === 'diary'
            ? '/api/v0/production-log-entries'
            : '/api/v0/me/watchlist/pageLid',
      );
      expect(write.init).toMatchObject({
        method: verb === 'watchlist' ? 'PATCH' : 'POST',
        credentials: 'include',
      });
      if (isList)
        expect(Object.fromEntries(new URLSearchParams(String(write.init.body)))).toEqual({
          liked: String(verb === 'list-like'),
          __csrf: 'page-csrf',
        });
      else {
        expect(new Headers(write.init.headers).get('x-csrf-token')).toBe('page-csrf');
        expect(JSON.parse(String(write.init.body))).toEqual(
          verb === 'diary'
            ? {
                productionId: 'pageLid',
                diaryDetails: { diaryDate: '2026-07-17', rewatch: false },
                tags: REQUEST.tags,
                like: true,
              }
            : { inWatchlist: false },
        );
      }
      dom.close();
      reloaded.close();
    }
  });

  test('a film write starts once the head is parsed, stops the page, and writes once', async () => {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const pending = letterboxdWebFetch(REQUEST);
    const dom = new Window({ url: `https://letterboxd.com${REQUEST.filmPath}` });
    let onMutation: (() => void) | undefined;
    let onContentLoaded: (() => void) | undefined;
    const document = {
      readyState: 'loading',
      querySelector: (selector: string) => dom.document.querySelector(selector),
      addEventListener: (_type: string, listener: () => void) => {
        onContentLoaded = listener;
      },
    };
    class MutationObserver {
      constructor(callback: () => void) {
        onMutation = callback;
      }
      observe() {}
      disconnect() {}
    }
    let stops = 0;
    const requests: string[] = [];
    const storage = new Map<string, string>();
    const window = {
      location: dom.location,
      stop: () => {
        stops += 1;
      },
      supermodelCSRF: 'csrf',
      ReactNativeWebView: { postMessage: handleLetterboxdMessage },
    };
    const fetch = async (url: string) => {
      requests.push(url);
      return new Response('{}');
    };
    new Function(
      'window',
      'document',
      'sessionStorage',
      'fetch',
      'MutationObserver',
      webView.pages[0].script,
    )(
      window,
      document,
      {
        getItem: (key: string) => storage.get(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      fetch,
      MutationObserver,
    );
    onMutation!();
    expect(requests).toHaveLength(0);
    dom.document.head.innerHTML =
      '<meta name="production:identifier" content=\'{"lid":"pageLid"}\'>';
    onMutation!();
    onContentLoaded!();
    expect(stops).toBe(1);
    expect(requests).toEqual(['/api/v0/production-log-entries']);
    expect((await pending).status).toBe(200);
    dom.close();
  });

  test('list likes refuse account, path, identifier, captcha, csrf and own-list failures without writing', async () => {
    for (const failure of [
      'account',
      'path',
      'identifier',
      'captcha',
      'csrf',
      'own-list',
    ] as const) {
      const webView = fakeWebView();
      registerLetterboxdWebView(webView.ref);
      const pending = letterboxdListLikeWebFetch({
        listPath: '/jack/list/classics/',
        username: 'gian',
        liked: true,
      });
      const dom = new Window({
        url: `https://letterboxd.com/${failure === 'path' ? 'jack/list/other' : 'jack/list/classics'}/`,
      });
      dom.document.body.innerHTML = `<section id="userpanel" data-owner="${failure === 'own-list' ? 'gian' : 'jack'}" data-list-identifier='{"type":"list","uid":"${failure === 'identifier' ? 'film:123' : 'filmlist:123'}"}'></section>`;
      const window = {
        location: dom.location,
        supermodelCSRF: failure === 'csrf' ? '' : 'csrf',
        person: {
          loggedIn: true,
          username: failure === 'account' ? 'other' : 'gian',
          trusted: failure !== 'captcha',
        },
        ReactNativeWebView: { postMessage: handleLetterboxdMessage },
      };
      const run = new Function(
        'window',
        'document',
        'sessionStorage',
        'fetch',
        webView.pages[0].script,
      );
      let writes = 0;
      run(window, dom.document, { getItem() {}, setItem() {} }, async () => {
        writes += 1;
        return Response.json({ result: true, liked: true });
      });
      expect((await pending).status).toBe(0);
      expect(writes).toBe(0);
      dom.close();
    }
  });

  test('a challenged diary or watchlist request relays the challenge marker, not its HTML', async () => {
    for (const [verb, challenged] of [
      ['diary', 'production-log-entries'],
      ['watchlist', 'letterboxd-metadata'],
    ] as const) {
      const webView = fakeWebView();
      registerLetterboxdWebView(webView.ref);
      const pending =
        verb === 'diary'
          ? letterboxdWebFetch(REQUEST)
          : letterboxdWatchlistWebFetch({ filmPath: REQUEST.filmPath, inWatchlist: true });
      const dom = new Window({ url: `https://letterboxd.com${REQUEST.filmPath}` });
      dom.document.head.innerHTML =
        '<meta name="production:identifier" content=\'{"lid":"pageLid"}\'>';
      const window = {
        location: dom.location,
        stop: () => {},
        supermodelCSRF: 'csrf',
        ReactNativeWebView: { postMessage: handleLetterboxdMessage },
      };
      const fetch = async (url: string) =>
        url.includes(challenged)
          ? new Response('<!DOCTYPE html><title>Just a moment...</title>', {
              status: 403,
              headers: { 'cf-mitigated': 'challenge' },
            })
          : Response.json({ csrf: 'csrf' });
      new Function('window', 'document', 'sessionStorage', 'fetch', webView.pages[0].script)(
        window,
        dom.document,
        { getItem() {}, setItem() {} },
        fetch,
      );
      expect(await pending).toEqual({ status: 0, body: 'challenge' });
      dom.close();
    }
  });

  test('each write gets its own page, settles only on its own message, and unloads once settled', async () => {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const log = letterboxdWebFetch(REQUEST);
    const removal = letterboxdWatchlistWebFetch({ filmPath: REQUEST.filmPath, inWatchlist: false });
    const [first, second] = webView.pages.map((page) => page.id);
    handleLetterboxdMessage('not json');
    handleLetterboxdMessage(JSON.stringify({ id: 'someone-else', status: 200, body: '{}' }));
    expect(webView.pages).toHaveLength(2);
    handleLetterboxdMessage(JSON.stringify({ id: first, status: 200, body: '{}' }));
    handleLetterboxdMessage(JSON.stringify({ id: second, status: 204, body: '' }));
    expect((await log).status).toBe(200);
    expect((await removal).status).toBe(204);
    expect(webView.pages).toHaveLength(0);
  });
});

test('list membership sets the requested state from fresh entries, without replay', async () => {
  for (const { present, existing, action } of [
    { present: true, existing: false, action: { action: 'ADD', listable: 'filmLid' } },
    { present: false, existing: true, action: { action: 'DELETE', position: 1 } },
    { present: true, existing: true, action: null },
    { present: false, existing: false, action: null },
  ]) {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const pending = letterboxdListMembershipFetch({
      listPath: '/gian/list/classics/',
      username: 'gian',
      filmPath: '/film/alien/',
      present,
    });
    expect(webView.pages[0].filmPath).toContain('/gian/list/classics/edit/');
    const dom = new Window({ url: 'https://letterboxd.com/gian/list/classics/edit/' });
    dom.document.body.innerHTML =
      '<div data-component-class="ListEditor" data-list-lid="listLid" data-list-version="4" data-list-url="/gian/list/classics/"></div>';
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetch = async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      switch (url) {
        case '/film/alien/':
          return new Response(
            '<meta name="production:identifier" content=\'{"type":"film","lid":"filmLid"}\'>',
          );
        case '/s/load-list-entries':
          return new Response(
            [
              { listable: { lid: 'other' } },
              ...(existing ? [{ listable: { lid: 'filmLid' } }] : []),
              { success: true },
            ]
              .map((entry) => JSON.stringify(entry))
              .join('\n'),
          );
        case '/api/v0/list/listLid':
          if (init?.method === 'PATCH')
            return Response.json({ messages: [], data: { id: 'listLid', version: 5 } });
          return new Response('Forbidden', { status: 403 });
        default:
          throw new Error(`Unexpected URL ${url}`);
      }
    };
    const window = {
      location: dom.location,
      person: { loggedIn: true, username: 'gian' },
      supermodelCSRF: 'csrf',
      ReactNativeWebView: { postMessage: handleLetterboxdMessage },
    };
    const storage = new Map();
    const sessionStorage = {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    const run = new Function(
      'window',
      'document',
      'sessionStorage',
      'fetch',
      'DOMParser',
      webView.pages[0].script,
    );
    run(window, dom.document, sessionStorage, fetch, dom.DOMParser);
    expect(await pending).toEqual({
      status: 200,
      body: JSON.stringify({ result: true, present, filmSlug: 'alien' }),
    });
    const writes = requests.filter((request) => request.init?.method === 'PATCH');
    expect(writes).toHaveLength(action == null ? 0 : 1);
    if (action != null)
      expect(JSON.parse(String(writes[0].init?.body))).toEqual({ version: 4, entries: [action] });
    const count = requests.length;
    run(window, dom.document, sessionStorage, fetch, dom.DOMParser);
    expect(requests).toHaveLength(count);
    dom.close();
  }
});

test('list membership refuses owner, account, path, version, entry, conflict, challenge, rejection and receipt failures', async () => {
  for (const failure of [
    'owner',
    'account',
    'path',
    'version',
    'incomplete',
    'conflict',
    'challenge',
    'rejected',
    'receipt',
  ] as const) {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const pending = letterboxdListMembershipFetch({
      listPath: '/gian/list/classics/',
      username: 'gian',
      filmPath: '/film/alien/',
      present: false,
    });
    const dom = new Window({
      url: `https://letterboxd.com/gian/list/${failure === 'path' ? 'other' : 'classics'}/edit/`,
    });
    dom.document.body.innerHTML = `<div data-component-class="ListEditor" data-list-lid="listLid" data-list-version="${failure === 'version' ? '' : '4'}" data-list-url="/${failure === 'owner' ? 'other' : 'gian'}/list/classics/"></div>`;
    let writes = 0;
    const fetch = async (url: string, init?: RequestInit) => {
      if (url === '/film/alien/')
        return new Response(
          '<meta name="production:identifier" content=\'{"type":"film","lid":"filmLid"}\'>',
        );
      if (url === '/s/load-list-entries')
        return new Response(
          '{"listable":{"lid":"filmLid"}}\n' + (failure === 'incomplete' ? '' : '{"success":true}'),
        );
      if (init?.method === 'PATCH') {
        writes += 1;
        return failure === 'conflict'
          ? new Response('{}', { status: 409 })
          : failure === 'challenge'
            ? new Response('Verify', { status: 403, headers: { 'cf-mitigated': 'challenge' } })
            : failure === 'rejected'
              ? Response.json({
                  messages: [
                    {
                      type: 'Error',
                      code: 'EmptyPublicList',
                      title: 'A public list must include at least one film.',
                    },
                  ],
                  data: { id: 'listLid', version: 4 },
                })
              : Response.json({ messages: [], data: { id: 'wrong-list', version: 5 } });
      }
      return new Response('Forbidden', { status: 403 });
    };
    const run = new Function(
      'window',
      'document',
      'sessionStorage',
      'fetch',
      'DOMParser',
      webView.pages[0].script,
    );
    run(
      {
        location: dom.location,
        person: { loggedIn: true, username: failure === 'account' ? 'other' : 'gian' },
        supermodelCSRF: 'csrf',
        ReactNativeWebView: { postMessage: handleLetterboxdMessage },
      },
      dom.document,
      { getItem() {}, setItem() {} },
      fetch,
      dom.DOMParser,
    );
    const result = await pending;
    expect(result.status).toBe(0);
    if (failure === 'challenge') expect(result.body).toContain('verification');
    if (failure === 'rejected')
      expect(result.body).toBe('A public list must include at least one film.');
    expect(writes).toBe(['conflict', 'challenge', 'rejected', 'receipt'].includes(failure) ? 1 : 0);
    dom.close();
  }
});

test('list creation resolves every film before one save and accepts only an owned list', async () => {
  for (const outcome of ['created', 'rejected', 'elsewhere'] as const) {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const pending = letterboxdListCreateFetch({
      username: 'gian',
      name: 'Classics',
      description: 'Old',
      tags: ['top 10'],
      sharing: 'Public',
      ranked: false,
      filmPaths: ['/film/alien/', '/film/alien/'],
    });
    expect(webView.pages[0].filmPath).toBe('/list/new/');
    const dom = new Window({ url: 'https://letterboxd.com/list/new/' });
    const saves: RequestInit[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      if (url === '/film/alien/')
        return new Response(
          '<meta name="production:identifier" content=\'{"type":"film","lid":"filmLid"}\'>',
        );
      if (url !== '/api/v0/lists' || init?.method !== 'POST')
        throw new Error(`Unexpected URL ${url}`);
      saves.push(init);
      return Response.json(
        outcome === 'rejected'
          ? { messages: [{ type: 'Error', code: 'DuplicateEntry', title: 'Duplicate film' }] }
          : {
              messages: [],
              data: {
                id: 'newLid',
                links: [
                  {
                    type: 'letterboxd',
                    url: `https://letterboxd.com/${outcome === 'created' ? 'gian' : 'jack'}/list/classics/`,
                  },
                ],
              },
            },
      );
    };
    const window = {
      location: dom.location,
      person: { loggedIn: true, username: 'gian' },
      supermodelCSRF: 'csrf',
      ReactNativeWebView: { postMessage: handleLetterboxdMessage },
    };
    new Function(
      'window',
      'document',
      'sessionStorage',
      'fetch',
      'DOMParser',
      webView.pages[0].script,
    )(window, dom.document, { getItem() {}, setItem() {} }, fetch, dom.DOMParser);
    const result = await pending;
    expect(saves).toHaveLength(1);
    expect(new Headers(saves[0].headers).get('X-CSRF-TOKEN')).toBe('csrf');
    expect(JSON.parse(String(saves[0].body))).toEqual({
      published: true,
      sharePolicy: 'You',
      name: 'Classics',
      description: 'Old',
      ranked: false,
      tags: ['top 10'],
      entries: [{ action: 'ADD', listable: 'filmLid' }],
    });
    if (outcome === 'created')
      expect(result).toEqual({
        status: 200,
        body: JSON.stringify({ result: true, listPath: '/gian/list/classics/' }),
      });
    else
      expect(result).toEqual({
        status: 0,
        body:
          outcome === 'rejected'
            ? 'Duplicate film'
            : 'Letterboxd did not confirm the new list. Check your lists before retrying.',
      });
    dom.close();
  }
});

test('list rename resends the editor settings and follows a new slug', async () => {
  const webView = fakeWebView();
  registerLetterboxdWebView(webView.ref);
  const pending = letterboxdListRenameFetch({
    listPath: '/gian/list/classics/',
    username: 'gian',
    name: 'Old classics',
  });
  expect(webView.pages[0].filmPath).toBe('/gian/list/classics/edit/');
  const dom = new Window({ url: 'https://letterboxd.com/gian/list/classics/edit/' });
  dom.document.body.innerHTML = `<div data-component-class="ListEditor" data-list-lid="listLid" data-list-version="4" data-list-url="/gian/list/classics/" data-list-type="private" data-list-share-policy="Friends" data-list-is-ranked="true" data-list-description="<b>Keep</b>" data-list-tags='["top 10"]'></div>`;
  const saves: RequestInit[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    expect(url).toBe('/api/v0/list/listLid');
    saves.push(init!);
    return Response.json({
      messages: [],
      data: {
        id: 'listLid',
        version: 5,
        links: [{ type: 'letterboxd', url: 'https://letterboxd.com/gian/list/old-classics/' }],
      },
    });
  };
  new Function(
    'window',
    'document',
    'sessionStorage',
    'fetch',
    'DOMParser',
    webView.pages[0].script,
  )(
    {
      location: dom.location,
      person: { loggedIn: true, username: 'gian' },
      supermodelCSRF: 'csrf',
      ReactNativeWebView: { postMessage: handleLetterboxdMessage },
    },
    dom.document,
    { getItem() {}, setItem() {} },
    fetch,
    dom.DOMParser,
  );
  expect(await pending).toEqual({
    status: 200,
    body: JSON.stringify({ result: true, listPath: '/gian/list/old-classics/' }),
  });
  expect(saves[0].method).toBe('PATCH');
  expect(JSON.parse(String(saves[0].body))).toEqual({
    version: 4,
    published: false,
    sharePolicy: 'Friends',
    name: 'Old classics',
    ranked: true,
    description: '<b>Keep</b>',
    tags: ['top 10'],
    entries: [],
  });
  dom.close();
});

test('a native log edit sends back the tags and like it read, and nothing without a full read', async () => {
  for (const { name, request, viewing, body } of [
    {
      name: 'edits the date and sends back the tags and like it read',
      viewing: {
        tags: ['imax'],
        liked: true,
        rewatch: false,
        viewingDate: '2026-11-01',
        viewingDateStr: '01 Nov 2026',
        viewingLid: 'readLid',
      },
      body: {
        diaryDetails: { diaryDate: '2026-11-02', rewatch: false },
        tags: ['imax'],
        like: true,
      },
    },
    {
      name: 'keeps the read viewingDate when only tags change',
      request: { diaryDate: null, addTags: ['cosy', 'imax'], removeTags: ['cinema'] },
      viewing: {
        tags: ['imax', 'cinema'],
        liked: false,
        rewatch: false,
        viewingDate: '2026-11-01',
        viewingDateStr: '01 Nov 2026',
        viewingLid: 'readLid',
      },
      body: {
        diaryDetails: { diaryDate: '2026-11-01', rewatch: false },
        tags: ['imax', 'cosy'],
        like: false,
      },
    },
    {
      name: 'sends nothing when the read has no tags',
      viewing: {
        liked: true,
        rewatch: false,
        viewingDate: '2026-11-01',
        viewingDateStr: '01 Nov 2026',
      },
      body: null,
    },
    {
      name: 'sends nothing when the read has no rewatch flag',
      viewing: {
        tags: ['imax'],
        liked: true,
        viewingDate: '2026-11-01',
        viewingDateStr: '01 Nov 2026',
      },
      body: null,
    },
    {
      name: 'sends nothing when keeping the date and viewingDate is absent',
      request: { diaryDate: null, addTags: ['cosy'], removeTags: [] },
      viewing: {
        tags: ['imax'],
        liked: true,
        rewatch: false,
        viewingDateStr: '01 Nov 2026',
      },
      body: null,
    },
  ]) {
    const webView = fakeWebView();
    registerLetterboxdWebView(webView.ref);
    const pending = letterboxdEditWebFetch({
      filmPath: '/film/tuner/',
      viewingId: 1621285235,
      viewingLid: 'hHdtwz',
      diaryDate: '2026-11-02',
      ...request,
    });
    const dom = new Window({ url: 'https://letterboxd.com/film/tuner/' });
    dom.document.head.innerHTML =
      '<meta name="production:identifier" content=\'{"lid":"pageLid"}\'>';
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const window = {
      location: dom.location,
      stop: () => {},
      supermodelCSRF: 'page-csrf',
      ReactNativeWebView: { postMessage: handleLetterboxdMessage },
    };
    const fetch = async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      if (url === '/viewing/1621285235/json/') return Response.json({ ...viewing, rating: 8 });
      return new Response('{"logEntry":{"id":"readLid"},"messages":[]}', { status: 200 });
    };
    const storage = new Map<string, string>();
    new Function('window', 'document', 'sessionStorage', 'fetch', webView.pages[0].script)(
      window,
      dom.document,
      {
        getItem: (key: string) => storage.get(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      fetch,
    );
    const response = await pending;
    if (body == null) {
      expect({ name, response }).toEqual({ name, response: { status: 0, body: 'no-viewing' } });
      expect(requests).toHaveLength(1);
    } else {
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      expect(requests[1].url).toBe('/api/v0/production-log-entry/readLid');
      expect(requests[1].init.method).toBe('PATCH');
      expect(JSON.parse(String(requests[1].init.body))).toEqual(body);
    }
    dom.close();
  }
});
