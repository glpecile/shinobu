import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  getLetterboxdUserscriptFetch,
  hasLetterboxdUserscript,
} from '@/lib/providers/letterboxd/userscript-bridge/index.web';

const script = await Bun.file(new URL('../public/letterboxd.user.js', import.meta.url)).text();
const run = new Function(
  'GM',
  'unsafeWindow',
  'GM_registerMenuCommand',
  `return ${script.slice(script.indexOf('(async ()'))}`,
);
const id = '12345678-1234-1234-1234-123456789abc';

test('keeps unsupported old-script writes blocked and detects installed-script capabilities', async () => {
  const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: app.document,
  });
  try {
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '3');
    expect(hasLetterboxdUserscript('log')).toBe(true);
    expect(hasLetterboxdUserscript('watchlist')).toBe(false);
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '4');
    expect(hasLetterboxdUserscript('watchlist')).toBe(true);
    expect(hasLetterboxdUserscript('watchlist-remove')).toBe(false);
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '5');
    expect(hasLetterboxdUserscript('log')).toBe(true);
    expect(hasLetterboxdUserscript('like')).toBe(false);
    expect(hasLetterboxdUserscript('list-like')).toBe(false);
    await expect(
      getLetterboxdUserscriptFetch('gian')!({
        filmPath: '/film/alien/',
        viewingDateStr: '2026-09-30',
        rewatch: false,
        tags: [],
        liked: true,
      }),
    ).rejects.toThrow('Update the Letterboxd script');
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '8');
    expect(hasLetterboxdUserscript('list-membership')).toBe(false);
    await run({}, { location: app.location, document: app.document, addEventListener() {} });
    expect(hasLetterboxdUserscript('watchlist-remove')).toBe(true);
    expect(hasLetterboxdUserscript('like')).toBe(true);
    expect(hasLetterboxdUserscript('list-like')).toBe(true);
    expect(hasLetterboxdUserscript('list-membership')).toBe(true);
    expect(hasLetterboxdUserscript('list-create')).toBe(true);
    expect(hasLetterboxdUserscript('edit')).toBe(true);
    expect(hasLetterboxdUserscript('read')).toBe(true);
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '12');
    expect(hasLetterboxdUserscript('edit')).toBe(true);
    expect(hasLetterboxdUserscript('read')).toBe(false);
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '11');
    expect(hasLetterboxdUserscript('list-rename')).toBe(true);
    expect(hasLetterboxdUserscript('edit')).toBe(false);
    app.document.documentElement.setAttribute('data-shinobu-letterboxd-bridge', '9');
    expect(hasLetterboxdUserscript('list-create')).toBe(false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
    app.close();
  }
});

test('attaches on a localhost dev port only after the trust-localhost opt-in', async () => {
  const dev = new Window({ url: 'http://localhost:8081/' });
  let reloaded = false;
  const page = {
    location: {
      origin: dev.location.origin,
      reload: () => {
        reloaded = true;
      },
    },
    document: dev.document,
    addEventListener() {},
  };
  const stored: Record<string, unknown> = {};
  let trust: (() => Promise<void>) | undefined;
  try {
    await run(
      {
        getValue: async () => false,
        setValue: async (key: string, value: unknown) => {
          stored[key] = value;
        },
      },
      page,
      (_name: string, callback: () => Promise<void>) => {
        trust = callback;
      },
    );
    expect(dev.document.documentElement.getAttribute('data-shinobu-letterboxd-bridge')).toBeNull();
    expect(dev.document.documentElement.hasAttribute('data-shinobu-letterboxd-untrusted')).toBe(
      true,
    );
    await trust?.();
    expect(stored['shinobu-trust-localhost']).toBe(true);
    expect(reloaded).toBe(true);
    await run({ getValue: async () => true }, page);
    expect(dev.document.documentElement.getAttribute('data-shinobu-letterboxd-bridge')).toBe('13');
  } finally {
    dev.close();
  }
});

const membershipWrites = [
  {
    name: 'adds a list entry through the browser session and returns a receipt',
    username: 'gian',
    path: '/gian/list/classics/',
    status: 200,
    body: '{"messages":[],"data":{"id":"listLid","version":5}}',
    sent: true,
    message: '',
    present: true,
  },
  {
    name: 'removes a list entry through the browser session',
    username: 'gian',
    path: '/gian/list/classics/',
    status: 200,
    body: '{"messages":[],"data":{"id":"listLid","version":5}}',
    sent: true,
    message: '',
    present: false,
  },
  {
    name: 'surfaces the reason Letterboxd rejects a list edit',
    username: 'gian',
    path: '/gian/list/classics/',
    status: 200,
    body: '{"messages":[{"type":"Error","code":"EmptyPublicList","title":"A public list must include at least one film."}],"data":{"id":"listLid","version":4}}',
    sent: true,
    message: 'A public list must include at least one film.',
    present: false,
  },
  {
    name: 'refuses browser membership writes to another owner',
    username: 'gian',
    path: '/jack/list/classics/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'own lists',
    present: false,
    owner: 'jack',
  },
];

const logWrites = [
  {
    name: 'hands a liked Shinobu log to the Letterboxd tab and returns its receipt',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{"logEntry":{"id":"abc"}}',
    sent: true,
    message: 'abc',
    liked: true,
  },
  {
    name: 'refuses a non-boolean like before opening a tab',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'Invalid Shinobu write request',
    liked: 'yes',
  },
  {
    name: 'resolves a TMDB redirect in the browser',
    username: 'gian',
    path: '/tmdb/348/',
    status: 200,
    body: '{"logEntry":{"id":"abc"}}',
    sent: true,
    message: 'abc',
  },
  {
    name: 'refuses to log to a different account',
    username: 'other',
    path: '/film/alien/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'signed in as other',
  },
  {
    name: 'refuses a different film',
    username: 'gian',
    path: '/film/wrong-film/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'different film',
  },
  {
    name: 'returns a challenge as a failure without retrying',
    username: 'gian',
    path: '/film/alien/',
    status: 403,
    body: '<title>Just a moment...</title>',
    sent: true,
    message: 'Cloudflare challenge',
  },
  {
    name: 'does not treat validation errors as success',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{"messages":[{"type":"Error","text":"Invalid film"}]}',
    sent: true,
    message: 'Invalid film',
  },
  {
    name: 'does not treat an empty response as a receipt',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{}',
    sent: true,
    message: 'No log receipt',
  },
];

const watchlistWrites = [
  {
    name: 'adds to the watchlist and returns the empty 204 receipt',
    username: 'gian',
    path: '/film/alien/',
    status: 204,
    body: '',
    sent: true,
    message: '',
    watchlist: true,
  },
  {
    name: 'acknowledges a watchlist removal with an empty 200 response and closes the tab',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '',
    sent: true,
    message: '',
    watchlist: false,
  },
  {
    name: 'acknowledges a successful JSON watchlist response',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{}',
    sent: true,
    message: '',
    watchlist: true,
  },
  {
    name: 'rejects watchlist API validation errors',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{"messages":[{"type":"Error","text":"Invalid film"}]}',
    sent: true,
    message: 'Invalid film',
    watchlist: false,
  },
  {
    name: 'rejects a watchlist failure marker',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '{"result":false}',
    sent: true,
    message: 'Watchlist rejected',
    watchlist: false,
  },
  {
    name: 'does not acknowledge an HTML watchlist response',
    username: 'gian',
    path: '/film/alien/',
    status: 200,
    body: '<html>Sign in</html>',
    sent: true,
    message: 'Non-JSON response',
    watchlist: false,
  },
  {
    name: 'removes from the watchlist and returns the empty 204 receipt',
    username: 'gian',
    path: '/film/alien/',
    status: 204,
    body: '',
    sent: true,
    message: '',
    watchlist: false,
  },
];

const listLikeWrites = [
  {
    name: 'likes a list through the signed-in tab and confirms its receipt',
    username: 'gian',
    path: '/jack/list/classics/',
    status: 200,
    body: '{"result":true,"liked":true}',
    sent: true,
    message: '',
    listLike: true,
  },
  {
    name: 'unlikes a list without captcha for an untrusted member',
    username: 'gian',
    path: '/jack/list/classics/',
    status: 200,
    body: '{"result":true,"liked":false}',
    sent: true,
    message: '',
    listLike: false,
    trusted: false,
  },
  {
    name: 'leaves captcha-required likes on Letterboxd',
    username: 'gian',
    path: '/jack/list/classics/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'complete its verification',
    listLike: true,
    trusted: false,
  },
  {
    name: 'rejects a different list before writing',
    username: 'gian',
    path: '/jack/list/wrong-list/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'different list',
    listLike: true,
  },
  {
    name: 'rejects a list traversal before opening a tab',
    username: 'gian',
    path: '/jack/list/../settings/',
    status: 200,
    body: '{}',
    sent: false,
    message: 'Invalid Shinobu',
    listLike: true,
  },
  {
    name: 'does not acknowledge a rejected list like',
    username: 'gian',
    path: '/jack/list/classics/',
    status: 200,
    body: '{"result":false,"liked":true}',
    sent: true,
    message: 'No confirmed like receipt',
    listLike: true,
  },
];

type TabWrite =
  | (typeof membershipWrites)[number]
  | (typeof logWrites)[number]
  | (typeof watchlistWrites)[number]
  | (typeof listLikeWrites)[number];

async function writeThroughTab({
  name,
  username,
  path,
  status,
  body,
  sent,
  message,
  ...options
}: TabWrite) {
  const watchlist = 'watchlist' in options;
  const listLike = 'listLike' in options;
  const listMembership = 'present' in options;
  const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
  const film = new Window({
    url: `https://letterboxd.com${listMembership ? path + 'edit/' : listLike ? '/jack/list/classics/' : '/film/alien/'}#shinobu-log=${id}`,
  });
  film.document.body.innerHTML = `<meta name="production:identifier" content='{"lid":"2awY","type":"film"}'><section id="userpanel" data-owner="${listMembership ? ('owner' in options ? options.owner : 'gian') : 'jack'}" data-list-identifier='{"type":"list","lid":"listLid","uid":"filmlist:79356687"}'></section>`;
  if (listMembership)
    film.document.body.innerHTML += `<div data-component-class="ListEditor" data-list-lid="listLid" data-list-version="4" data-list-url="${path}"></div>`;
  film.document.body.dataset.tmdbType = 'movie';
  film.document.body.dataset.tmdbId = '348';
  const storage = new Map<string, unknown>();
  let storageListener: ((key: string, old: unknown, value: unknown) => void) | undefined;
  let appListener: (event: unknown) => Promise<void>;
  let receive!: (response: { status: number; body: string }) => void;
  const result = new Promise<{ status: number; body: string }>((resolve) => {
    receive = resolve;
  });
  const requests: RequestInit[] = [];
  let closed = false;
  const appPage = {
    location: app.location,
    document: app.document,
    addEventListener: (_name: string, callback: typeof appListener) => {
      appListener = callback;
    },
    postMessage: (data: { response: { status: number; body: string } }) => receive(data.response),
  };
  const filmPage = {
    location: film.location,
    document: film.document,
    DOMParser: film.DOMParser,
    person: {
      loggedIn: true,
      username,
      trusted: !('trusted' in options) || options.trusted,
    },
    supermodelCSRF: 'test-csrf',
    fetch: async (url: string, init?: RequestInit) => {
      if (listMembership) {
        if (url === '/film/alien/')
          return new Response(
            `<meta name="production:identifier" content='{"type":"film","lid":"2awY"}'>`,
          );
        if (url === '/s/load-list-entries')
          return new Response(
            (options.present ? '' : '{"listable":{"lid":"2awY"}}\n') + '{"success":true}',
          );
        if (init?.method !== 'PATCH') return new Response('Forbidden', { status: 403 });
      }
      expect(url).toBe(
        listMembership
          ? '/api/v0/list/listLid'
          : listLike
            ? '/s/filmlist:79356687/like/'
            : watchlist
              ? '/api/v0/me/watchlist/2awY'
              : '/api/v0/production-log-entries',
      );
      requests.push(init!);
      return new Response(status === 204 ? null : body, { status });
    },
  };
  const gm = {
    getValue: async (key: string) => storage.get(key),
    setValue: async (key: string, value: unknown) => {
      storage.set(key, value);
      if (key.includes('response-')) storageListener?.(key, undefined, value);
    },
    deleteValue: async (key: string) => {
      storage.delete(key);
    },
    addValueChangeListener: async (_key: string, callback: typeof storageListener) => {
      storageListener = callback;
      return 1;
    },
    removeValueChangeListener: async () => {
      storageListener = undefined;
    },
    openInTab: async (url: string) => {
      expect(url).toBe(
        `https://letterboxd.com${path}${listMembership ? 'edit/' : ''}#shinobu-log=${id}`,
      );
      await run(gm, filmPage);
      return {
        close() {
          closed = true;
        },
      };
    },
  };
  await run(gm, appPage);
  const event = {
    source: appPage,
    origin: app.location.origin,
    data: {
      type: listMembership
        ? 'shinobu-letterboxd-list-membership'
        : listLike
          ? 'shinobu-letterboxd-list-like'
          : watchlist
            ? 'shinobu-letterboxd-watchlist'
            : 'shinobu-letterboxd-log',
      id,
      request: {
        username: 'gian',
        ...(listMembership
          ? {
              listPath: path,
              filmPath: '/film/alien/',
              present: options.present,
            }
          : listLike
            ? { listPath: path, liked: options.listLike }
            : {
                filmPath: path,
                ...(watchlist
                  ? { inWatchlist: options.watchlist }
                  : {
                      viewingDateStr: '2026-09-30',
                      rewatch: false,
                      tags: ['spike'],
                      ...('liked' in options ? { liked: options.liked } : {}),
                    }),
              }),
      },
    },
  };
  await appListener!(event);
  const response = await result;
  const answered = message === 'abc' || message === '';
  expect({ name, closed, status: response.status, requests: requests.length }).toEqual({
    name,
    closed: answered,
    status: answered ? status : 0,
    requests: sent ? 1 : 0,
  });
  expect(response.body).toContain(message);
  if (sent) {
    expect(requests[0].credentials).toBe('include');
    expect(requests[0].method).toBe(watchlist || listMembership ? 'PATCH' : 'POST');
    if (listMembership)
      expect(JSON.parse(String(requests[0].body))).toEqual({
        version: 4,
        entries: [
          options.present ? { action: 'ADD', listable: '2awY' } : { action: 'DELETE', position: 0 },
        ],
      });
    else if (listLike)
      expect(Object.fromEntries(new URLSearchParams(String(requests[0].body)))).toEqual({
        liked: String(options.listLike),
        __csrf: 'test-csrf',
      });
    else
      expect(JSON.parse(String(requests[0].body))).toEqual(
        watchlist
          ? { inWatchlist: options.watchlist }
          : {
              productionId: '2awY',
              diaryDetails: { diaryDate: '2026-09-30', rewatch: false },
              tags: ['spike'],
              like: 'liked' in options && options.liked === true,
            },
      );
  }
  await run(gm, filmPage);
  await appListener!(event);
  expect(requests).toHaveLength(sent ? 1 : 0);
  expect(storage.size).toBe(0);
  app.close();
  film.close();
}

test('a film log goes through the signed-in tab only for the same member and film, and only a real receipt counts', async () => {
  for (const c of logWrites) await writeThroughTab(c);
});

test('a watchlist write through the tab acknowledges only a confirmed response', async () => {
  for (const c of watchlistWrites) await writeThroughTab(c);
});

test('a list like through the tab checks the list and captcha before writing', async () => {
  for (const c of listLikeWrites) await writeThroughTab(c);
});

test("a list membership write through the tab stays on the member's own lists", async () => {
  for (const c of membershipWrites) await writeThroughTab(c);
});

const listCreations = [
  {
    name: 'creates a list in the signed-in tab and returns its path',
    owner: 'gian',
    body: { messages: [] },
    result: '/gian/list/rainy-day/',
  },
  {
    name: 'reports Letterboxd validation errors',
    owner: 'gian',
    body: { messages: [{ type: 'Error', title: 'Duplicate film' }] },
    result: 'Duplicate film',
  },
  {
    name: 'refuses a receipt for another member',
    owner: 'jack',
    body: { messages: [] },
    result: 'did not confirm',
  },
];

test("list creation returns the new path, surfaces validation errors and refuses another member's receipt", async () => {
  for (const { owner, body, result: expected } of listCreations) {
    const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
    const tab = new Window({
      url: `https://letterboxd.com/list/new/#shinobu-log=${id}`,
    });
    const storage = new Map<string, unknown>();
    let storageListener: ((key: string, old: unknown, value: unknown) => void) | undefined;
    let appListener!: (event: unknown) => Promise<void>;
    let receive!: (response: { status: number; body: string }) => void;
    const response = new Promise<{ status: number; body: string }>((resolve) => {
      receive = resolve;
    });
    const saves: RequestInit[] = [];
    const appPage = {
      location: app.location,
      document: app.document,
      addEventListener: (_name: string, callback: typeof appListener) => {
        appListener = callback;
      },
      postMessage: (data: { response: { status: number; body: string } }) => receive(data.response),
    };
    const tabPage = {
      location: tab.location,
      document: tab.document,
      DOMParser: tab.DOMParser,
      person: { loggedIn: true, username: 'gian' },
      supermodelCSRF: 'test-csrf',
      fetch: async (url: string, init?: RequestInit) => {
        if (url === '/film/alien/')
          return new Response(
            `<meta name="production:identifier" content='{"type":"film","lid":"2awY"}'>`,
          );
        expect(url).toBe('/api/v0/lists');
        saves.push(init!);
        return Response.json({
          ...body,
          data: {
            id: 'newLid',
            links: [
              {
                type: 'letterboxd',
                url: `https://letterboxd.com/${owner}/list/rainy-day/`,
              },
            ],
          },
        });
      },
    };
    const gm = {
      getValue: async (key: string) => storage.get(key),
      setValue: async (key: string, value: unknown) => {
        storage.set(key, value);
        if (key.includes('response-')) storageListener?.(key, undefined, value);
      },
      deleteValue: async (key: string) => {
        storage.delete(key);
      },
      addValueChangeListener: async (_key: string, callback: typeof storageListener) => {
        storageListener = callback;
        return 1;
      },
      removeValueChangeListener: async () => {
        storageListener = undefined;
      },
      openInTab: async (url: string) => {
        expect(url).toBe(`https://letterboxd.com/list/new/#shinobu-log=${id}`);
        await run(gm, tabPage);
        return { close() {} };
      },
    };
    await run(gm, appPage);
    await appListener({
      source: appPage,
      origin: app.location.origin,
      data: {
        type: 'shinobu-letterboxd-list-create',
        id,
        request: {
          username: 'gian',
          name: 'Rainy day',
          description: '',
          tags: ['cosy'],
          sharing: 'Friends',
          ranked: true,
          filmPaths: ['/film/alien/', '/film/alien/'],
        },
      },
    });
    const { status, body: received } = await response;
    expect(saves).toHaveLength(1);
    expect(JSON.parse(String(saves[0].body))).toEqual({
      published: false,
      sharePolicy: 'Friends',
      name: 'Rainy day',
      description: '',
      ranked: true,
      tags: ['cosy'],
      entries: [{ action: 'ADD', listable: '2awY' }],
    });
    expect(status).toBe(expected.startsWith('/') ? 200 : 0);
    expect(received).toContain(expected);
    app.close();
    tab.close();
  }
});

const logEdits = [
  {
    name: 'moves the date and sends back the tags and like it read',
    request: { diaryDate: '2026-11-02' },
    viewing: {
      tags: ['cosy'],
      liked: true,
      rewatch: true,
      viewingDate: '2026-11-01',
      viewingDateStr: '01 Nov 2026',
    },
    body: {
      diaryDetails: { diaryDate: '2026-11-02', rewatch: true },
      tags: ['cosy'],
      like: true,
    },
    message: 'hHdtwz',
  },
  {
    name: 'keeps the date and applies tag changes and like',
    request: {
      diaryDate: null,
      addTags: ['new', 'kept'],
      removeTags: ['old'],
      liked: false,
    },
    viewing: {
      tags: ['old', 'kept'],
      liked: true,
      rewatch: false,
      viewingDate: '2026-11-01',
      viewingDateStr: '01 Nov 2026',
    },
    body: {
      diaryDetails: { diaryDate: '2026-11-01', rewatch: false },
      tags: ['kept', 'new'],
      like: false,
    },
    message: 'hHdtwz',
  },
  {
    name: 'sends nothing when the read has no tags',
    request: { diaryDate: '2026-11-02' },
    viewing: {
      liked: true,
      rewatch: false,
      viewingDate: '2026-11-01',
      viewingDateStr: '01 Nov 2026',
    },
    body: null,
    message: 'Could not read the Letterboxd log',
  },
  {
    name: 'sends nothing when the read has no like and the edit sets none',
    request: { diaryDate: '2026-11-02' },
    viewing: {
      tags: ['cosy'],
      rewatch: true,
      viewingDate: '2026-11-01',
      viewingDateStr: '01 Nov 2026',
    },
    body: null,
    message: 'Could not read the Letterboxd log',
  },
  {
    name: 'sends nothing when keeping the date and viewingDate is absent',
    request: { diaryDate: null, addTags: ['new'], removeTags: [] },
    viewing: {
      tags: ['cosy'],
      liked: true,
      rewatch: false,
      viewingDateStr: '01 Nov 2026',
    },
    body: null,
    message: 'Could not read the Letterboxd log',
  },
];

test('a log edit sends back what it read plus the changes, and sends nothing on an incomplete read', async () => {
  for (const { request, viewing, body, message } of logEdits) {
    const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
    const tab = new Window({
      url: `https://letterboxd.com/film/alien/#shinobu-log=${id}`,
    });
    tab.document.body.innerHTML = `<meta name="production:identifier" content='{"lid":"2awY","type":"film"}'>`;
    const storage = new Map<string, unknown>();
    let storageListener: ((key: string, old: unknown, value: unknown) => void) | undefined;
    let appListener!: (event: unknown) => Promise<void>;
    let receive!: (response: { status: number; body: string }) => void;
    const response = new Promise<{ status: number; body: string }>((resolve) => {
      receive = resolve;
    });
    const saves: Array<{ url: string; init: RequestInit }> = [];
    const appPage = {
      location: app.location,
      document: app.document,
      addEventListener: (_name: string, callback: typeof appListener) => {
        appListener = callback;
      },
      postMessage: (data: { response: { status: number; body: string } }) => receive(data.response),
    };
    const tabPage = {
      location: tab.location,
      document: tab.document,
      person: { loggedIn: true, username: 'gian' },
      supermodelCSRF: 'page-csrf',
      fetch: async (url: string, init?: RequestInit) => {
        if (url === '/viewing/1621285235/json/')
          return Response.json({
            ...viewing,
            viewingLid: 'hHdtwz',
            csrf: 'viewing-csrf',
            rating: 8,
          });
        saves.push({ url, init: init! });
        return Response.json({ logEntry: { id: 'hHdtwz' }, messages: [] });
      },
    };
    const gm = {
      getValue: async (key: string) => storage.get(key),
      setValue: async (key: string, value: unknown) => {
        storage.set(key, value);
        if (key.includes('response-')) storageListener?.(key, undefined, value);
      },
      deleteValue: async (key: string) => {
        storage.delete(key);
      },
      addValueChangeListener: async (_key: string, callback: typeof storageListener) => {
        storageListener = callback;
        return 1;
      },
      removeValueChangeListener: async () => {
        storageListener = undefined;
      },
      openInTab: async (url: string) => {
        expect(url).toBe(`https://letterboxd.com/film/alien/#shinobu-log=${id}`);
        await run(gm, tabPage);
        return { close() {} };
      },
    };
    await run(gm, appPage);
    await appListener({
      source: appPage,
      origin: app.location.origin,
      data: {
        type: 'shinobu-letterboxd-edit',
        id,
        request: {
          username: 'gian',
          filmPath: '/film/alien/',
          viewingId: 1621285235,
          viewingLid: 'hHdtwz',
          ...request,
        },
      },
    });
    const received = await response;
    expect(received.body).toContain(message);
    if (body == null) {
      expect(saves).toHaveLength(0);
    } else {
      expect(saves).toHaveLength(1);
      expect(saves[0].url).toBe('/api/v0/production-log-entry/hHdtwz');
      expect(saves[0].init.method).toBe('PATCH');
      expect(new Headers(saves[0].init.headers).get('X-CSRF-TOKEN')).toBe('viewing-csrf');
      expect(JSON.parse(String(saves[0].init.body))).toEqual(body);
    }
    app.close();
    tab.close();
  }
});

test('refuses an edit with a malformed viewing id before opening a tab', async () => {
  const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
  let appListener!: (event: unknown) => Promise<void>;
  let receive!: (response: { status: number; body: string }) => void;
  const response = new Promise<{ status: number; body: string }>((resolve) => {
    receive = resolve;
  });
  const appPage = {
    location: app.location,
    document: app.document,
    addEventListener: (_name: string, callback: typeof appListener) => {
      appListener = callback;
    },
    postMessage: (data: { response: { status: number; body: string } }) => receive(data.response),
  };
  let opened = false;
  const gm = {
    deleteValue: async () => {},
    openInTab: async () => {
      opened = true;
    },
  };
  await run(gm, appPage);
  await appListener({
    source: appPage,
    origin: app.location.origin,
    data: {
      type: 'shinobu-letterboxd-edit',
      id,
      request: {
        username: 'gian',
        filmPath: '/film/alien/',
        viewingId: '1/../2',
        viewingLid: 'hHdtwz',
        diaryDate: null,
      },
    },
  });
  expect((await response).body).toContain('Invalid Shinobu write request');
  expect(opened).toBe(false);
  app.close();
});

test('a read returns an allowed public page without cookies and refuses every other address', async () => {
  const app = new Window({ url: 'https://shinobu.glpecile.xyz/' });
  const requests: Record<string, unknown>[] = [];
  const posted: { id: string; response: { status: number; body: string } }[] = [];
  let receive!: (event: unknown) => Promise<void>;
  const page = {
    location: app.location,
    document: app.document,
    addEventListener: (_type: string, listener: typeof receive) => {
      receive = listener;
    },
    postMessage: (message: (typeof posted)[number]) => posted.push(message),
  };
  const GM = {
    xmlHttpRequest: (details: {
      url: string;
      onload: (result: object) => void;
      onerror: () => void;
    }) => {
      requests.push(details);
      if (details.url.endsWith('/tags/')) details.onerror();
      else details.onload({ status: 200, responseText: '<html>lists</html>' });
    },
  };
  const read = async (path: unknown, index: number) => {
    await receive({
      source: page,
      origin: app.location.origin,
      data: {
        type: 'shinobu-letterboxd-read',
        id: id.slice(0, -1) + index,
        request: { path },
      },
    });
    return posted.at(-1)?.response;
  };
  try {
    await run(GM, page);
    for (const [index, path] of ['/gian/lists/', '/gian/likes/lists/page/2/'].entries())
      expect(await read(path, index)).toEqual({ status: 200, body: '<html>lists</html>' });
    expect(requests[0]).toMatchObject({
      method: 'GET',
      url: 'https://letterboxd.com/gian/lists/',
      anonymous: true,
    });
    expect(await read('/gian/tags/', 2)).toMatchObject({ status: 0 });
    expect(requests).toHaveLength(3);
    const refused = [
      '/settings/',
      '//evil.test/lists/',
      '/gian/lists/../../settings/',
      '/a@evil.test/tags/',
      null,
    ];
    for (const [index, path] of refused.entries())
      expect(await read(path, index + 3)).toMatchObject({ status: 0 });
    expect(requests).toHaveLength(3);
  } finally {
    app.close();
  }
});
