import { describe, expect, it } from '@jest/globals';

import type { Account } from '../models/Account';
import { trackSession, type SessionState } from './sessionTracking';

const userA: Account = { id: 'a', email: 'a@example.com' };

// A fake repository where the test decides when the saved session is read and when events arrive.
function fakeRepository() {
  let resolveRead: (account: Account | null) => void = () => {};
  let rejectRead: (error: unknown) => void = () => {};
  let listener: ((account: Account | null) => void) | null = null;
  let unsubscribed = false;
  return {
    repository: {
      getCurrentAccount: () =>
        new Promise<Account | null>((resolve, reject) => {
          resolveRead = resolve;
          rejectRead = reject;
        }),
      onAccountChange: (l: (account: Account | null) => void) => {
        listener = l;
        return () => {
          unsubscribed = true;
        };
      },
    },
    finishRead: (account: Account | null) => resolveRead(account),
    failRead: (error: unknown) => rejectRead(error),
    emit: (account: Account | null) => listener?.(account),
    isUnsubscribed: () => unsubscribed,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('trackSession', () => {
  it('reports nothing until the saved session has been read', async () => {
    const fake = fakeRepository();
    const states: SessionState[] = [];
    trackSession(fake.repository, (s) => states.push(s));
    await settle();
    expect(states).toEqual([]); // still loading: the navigator must not choose "logged out" yet
  });

  it('restores a saved session (authenticated reload / deep link)', async () => {
    const fake = fakeRepository();
    const states: SessionState[] = [];
    trackSession(fake.repository, (s) => states.push(s));
    fake.finishRead(userA);
    await settle();
    expect(states).toEqual([{ account: userA, isLoading: false }]);
  });

  it('reports logged out when there is no saved session or it cannot be read', async () => {
    const none = fakeRepository();
    const s1: SessionState[] = [];
    trackSession(none.repository, (s) => s1.push(s));
    none.finishRead(null);
    await settle();
    expect(s1).toEqual([{ account: null, isLoading: false }]);

    const broken = fakeRepository();
    const s2: SessionState[] = [];
    trackSession(broken.repository, (s) => s2.push(s));
    broken.failRead(new Error('storage unavailable'));
    await settle();
    expect(s2).toEqual([{ account: null, isLoading: false }]);
  });

  it('does not let a slow first read overwrite a newer log out', async () => {
    const fake = fakeRepository();
    const states: SessionState[] = [];
    trackSession(fake.repository, (s) => states.push(s));
    fake.emit(null); // logged out (or session ended) while the first read was still running
    fake.finishRead(userA); // stale result
    await settle();
    expect(states).toEqual([{ account: null, isLoading: false }]);
  });

  it('follows log in and log out after loading', async () => {
    const fake = fakeRepository();
    const states: SessionState[] = [];
    trackSession(fake.repository, (s) => states.push(s));
    fake.finishRead(null);
    await settle();
    fake.emit(userA);
    fake.emit(null);
    expect(states.map((s) => s.account)).toEqual([null, userA, null]);
    expect(states.every((s) => !s.isLoading)).toBe(true);
  });

  it('stops listening and ignores late results after stop()', async () => {
    const fake = fakeRepository();
    const states: SessionState[] = [];
    const stop = trackSession(fake.repository, (s) => states.push(s));
    stop();
    fake.finishRead(userA);
    fake.emit(userA);
    await settle();
    expect(states).toEqual([]);
    expect(fake.isUnsubscribed()).toBe(true);
  });
});
