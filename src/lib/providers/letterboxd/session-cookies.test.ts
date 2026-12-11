import { describe, expect, it } from 'bun:test';

import { captureLoginFromCookies, type CookiePair } from './session-cookies';

const signedIn = (extra: CookiePair[] = []): CookiePair[] => [
  { name: 'letterboxd.signed.in.as', value: 'gian' },
  { name: 'com.xk72.webparts.csrf', value: 'abc123' },
  ...extra,
];

describe('captureLoginFromCookies', () => {
  it('returns null without a non-empty signed-in marker and a csrf cookie', () => {
    expect(
      captureLoginFromCookies([
        { name: 'com.xk72.webparts.csrf', value: 'abc123' },
        { name: '_ga', value: 'GA1.1.2' },
      ]),
    ).toBeNull();
    expect(
      captureLoginFromCookies([{ name: 'letterboxd.signed.in.as', value: 'gian' }]),
    ).toBeNull();
    expect(
      captureLoginFromCookies([
        { name: 'letterboxd.signed.in.as', value: '' },
        { name: 'com.xk72.webparts.csrf', value: 'abc123' },
      ]),
    ).toBeNull();
  });

  it('captures username, csrf, every non-empty cookie and the login User-Agent', () => {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
    const captured = captureLoginFromCookies(
      signedIn([
        { name: 'com.xk72.malt', value: 'session-token' },
        { name: '_ga', value: 'GA1.1.2' },
        { name: 'dropped', value: '' },
      ]),
      ua,
    );
    expect(captured?.username).toBe('gian');
    expect(captured?.session.csrf).toBe('abc123');
    expect(captured?.session.cookie).toBe(
      'letterboxd.signed.in.as=gian; com.xk72.webparts.csrf=abc123; com.xk72.malt=session-token; _ga=GA1.1.2',
    );
    expect(captured?.session.userAgent).toBe(ua);

    expect(captureLoginFromCookies(signedIn())?.session.userAgent).toBeUndefined();
    expect(captureLoginFromCookies(signedIn(), '  ')?.session.userAgent).toBeUndefined();
    expect(
      captureLoginFromCookies([
        { name: 'letterboxd.signed.in.as', value: 'gian%20p' },
        { name: 'com.xk72.webparts.csrf', value: 'abc123' },
      ])?.username,
    ).toBe('gian p');
  });
});
