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

  describe('documentId on the medical documents page', () => {
    const DOC = '3f2b8c1e-9a4d-4e6b-8f0a-1c2d3e4f5a6b';
    const documents = `/profiles/${PROFILE}/documents`;

    it('keeps a valid documentId (lower-cased), dropping everything else', () => {
      expect(toSafeDestination(`${documents}?documentId=${DOC}`)).toBe(`${documents}?documentId=${DOC}`);
      expect(toSafeDestination(`${documents}?documentId=${DOC.toUpperCase()}`)).toBe(`${documents}?documentId=${DOC}`);
      expect(toSafeDestination(`${documents}/?documentId=${DOC}#x`)).toBe(`${documents}?documentId=${DOC}`);
      expect(toSafeDestination(`${documents}?next=https://evil.example&documentId=${DOC}&x=1`)).toBe(`${documents}?documentId=${DOC}`);
    });

    it('drops an invalid, encoded or repeated documentId but keeps the page', () => {
      for (const query of [
        'documentId=not-a-uuid',
        'documentId=',
        `documentId=${DOC}%26next%3Dhttps%3A%2F%2Fevil.example`,
        `documentId=${DOC}/../../login`,
        `documentId=${DOC}&documentId=${DOC}`,
        `documentid=${DOC}`,
        `xdocumentId=${DOC}`,
      ]) {
        expect(toSafeDestination(`${documents}?${query}`)).toBe(documents);
      }
    });

    it('never keeps documentId on any other page', () => {
      expect(toSafeDestination(`/profiles/${PROFILE}/health?documentId=${DOC}`)).toBe(`/profiles/${PROFILE}/health`);
      expect(toSafeDestination(`/profiles/${PROFILE}?documentId=${DOC}`)).toBe(`/profiles/${PROFILE}`);
    });

    it('still checks the profile, and the parameter survives a web link', async () => {
      const url = `http://localhost:8081${documents}?documentId=${DOC}`;
      const checked: string[] = [];
      const result = await resolveDestination(toSafeDestination(urlToAppPath(url, 'myfirstapp')), async (id) => {
        checked.push(id);
      });
      expect(result).toBe(`${documents}?documentId=${DOC}`);
      expect(checked).toEqual([PROFILE]);
    });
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

describe('symptom pages', () => {
  const profile = '/profiles/3f2c1a9e-0000-4000-8000-000000000001/symptoms';

  it.each(['', '/new', '/analytics', '/body', '/report', '/area/lower-back', '/3f2c1a9e-0000-4000-8000-000000000002'])(
    'returns to symptoms%s after login',
    (rest) => {
      expect(toSafeDestination(profile + rest)).toBe(profile + rest);
    },
  );

  it.each(['/voice/3f2c1a9e-0000-4000-8000-000000000002', '/area/lower-back/extra', '/../sharing', '/area/..'])('rejects symptoms%s', (rest) => {
    expect(toSafeDestination(profile + rest)).toBeNull();
  });

  it('drops query parameters', () => {
    expect(toSafeDestination(profile + '?next=https://example.com')).toBe(profile);
  });
});
