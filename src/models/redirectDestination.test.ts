import { describe, expect, it } from '@jest/globals';

import { AppError } from './errors';
import { profileIdOf, resolveDestination, toSafeDestination, urlToAppPath } from './redirectDestination';

const PROFILE = 'bb9313c4-8c70-4f22-8ef0-23dae03c14f2';

describe('toSafeDestination', () => {
  it('accepts this app\'s protected pages', () => {
    for (const path of [
      '/profiles/new',
      `/profiles/${PROFILE}`,
      `/profiles/${PROFILE}/health`,
      `/profiles/${PROFILE}/sharing`,
      `/profiles/${PROFILE}/documents`,
      `/profiles/${PROFILE}/medications/new`,
      `/profiles/${PROFILE}/medications/demo-medication-metformin/stock`,
      `/profiles/${PROFILE}/prescriptions/abc_123/edit`,
      '/profiles/demo-profile-father/edit',
    ]) {
      expect(toSafeDestination(path)).toBe(path);
    }
  });

  it('drops a trailing slash, the query string and the #fragment', () => {
    expect(toSafeDestination(`/profiles/${PROFILE}/health/`)).toBe(`/profiles/${PROFILE}/health`);
    expect(toSafeDestination(`/profiles/${PROFILE}/health?next=https://evil.example`)).toBe(`/profiles/${PROFILE}/health`);
    expect(toSafeDestination(`/profiles/${PROFILE}#x`)).toBe(`/profiles/${PROFILE}`);
  });

  it('rejects other websites and scheme or protocol-relative links', () => {
    for (const path of [
      'https://evil.example/profiles/new',
      '//evil.example/profiles/new',
      '/\\evil.example',
      'javascript:alert(1)',
      'myfirstapp://profiles/new',
      'profiles/new',
    ]) {
      expect(toSafeDestination(path)).toBeNull();
    }
  });

  it('rejects unknown, malformed or tricky paths', () => {
    for (const path of [
      '',
      '/',
      '/login',
      '/register',
      '/profiles',
      `/profiles/${PROFILE}/unknown`,
      `/profiles/${PROFILE}/../../login`,
      `/profiles/%2F%2Fevil.example/health`,
      `/profiles/${PROFILE}/health/extra`,
      '/profiles/a b/health',
      `/profiles/${'x'.repeat(65)}`,
      `/profiles/${PROFILE}/${'a'.repeat(600)}`,
    ]) {
      expect(toSafeDestination(path)).toBeNull();
    }
    expect(toSafeDestination(null)).toBeNull();
    expect(toSafeDestination(undefined)).toBeNull();
  });
});

describe('urlToAppPath', () => {
  it('reads web, app-scheme and Expo Go links', () => {
    expect(urlToAppPath(`http://localhost:8081/profiles/${PROFILE}/health`, 'myfirstapp')).toBe(`/profiles/${PROFILE}/health`);
    expect(urlToAppPath(`myfirstapp://profiles/${PROFILE}/health`, 'myfirstapp')).toBe(`/profiles/${PROFILE}/health`);
    expect(urlToAppPath(`exp://192.168.1.5:8081/--/profiles/${PROFILE}`, 'myfirstapp')).toBe(`/profiles/${PROFILE}`);
  });

  it('ignores other schemes and anything it does not recognise', () => {
    expect(urlToAppPath('otherapp://profiles/new', 'myfirstapp')).toBeNull();
    expect(urlToAppPath('exp://192.168.1.5:8081', 'myfirstapp')).toBeNull();
    expect(urlToAppPath('not a url', 'myfirstapp')).toBeNull();
    expect(urlToAppPath(null, 'myfirstapp')).toBeNull();
  });

  it('a link to another website never becomes a destination', () => {
    // the path of an external link is only ever used as a path on this app, and must pass the list
    expect(toSafeDestination(urlToAppPath('https://evil.example/', 'myfirstapp'))).toBeNull();
    expect(toSafeDestination(urlToAppPath('myfirstapp:////evil.example/x', 'myfirstapp'))).toBeNull();
  });
});

describe('profileIdOf', () => {
  it('finds the profile of a destination', () => {
    expect(profileIdOf(`/profiles/${PROFILE}/health`)).toBe(PROFILE);
    expect(profileIdOf('/profiles/new')).toBeNull();
  });
});

describe('resolveDestination', () => {
  it('opens the page when the user still has access to the profile', async () => {
    const checked: string[] = [];
    const result = await resolveDestination(`/profiles/${PROFILE}/health`, async (id) => {
      checked.push(id);
    });
    expect(result).toBe(`/profiles/${PROFILE}/health`);
    expect(checked).toEqual([PROFILE]);
  });

  it('stays on the profiles list when access was lost or the check fails', async () => {
    expect(await resolveDestination(`/profiles/${PROFILE}/health`, () => Promise.reject(new AppError('not_found')))).toBeNull();
    expect(await resolveDestination(`/profiles/${PROFILE}`, () => Promise.reject(new AppError('offline')))).toBeNull();
  });

  it('needs no profile check for New profile, and never checks an unsafe destination', async () => {
    let calls = 0;
    const check = async () => {
      calls += 1;
    };
    expect(await resolveDestination('/profiles/new', check)).toBe('/profiles/new');
    expect(await resolveDestination('https://evil.example', check)).toBeNull();
    expect(await resolveDestination(null, check)).toBeNull();
    expect(calls).toBe(0);
  });
});
