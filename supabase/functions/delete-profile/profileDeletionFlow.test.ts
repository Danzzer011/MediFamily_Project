import { describe, expect, it } from '@jest/globals';

import {
  codeFromRpcError,
  isObjectOfProfile,
  MAX_ROUNDS,
  parseDeleteProfileRequest,
  type ProfileDeletionDependencies,
  REMOVE_BATCH,
  RpcError,
  runProfileDeletion,
  statusFor,
} from './profileDeletionFlow';

const PROFILE = '1c930bef-6118-4730-9078-0c1dc6285305';
const OTHER = '62f0b632-846c-40b9-9b4e-1864c7c7e118';
const ACTOR = '00000000-0000-4000-8000-00000000000a';
const request = { profileId: PROFILE, expectedVersion: 3 };
const file = (n: number) => `${PROFILE}/folder${String(n).padStart(4, '0')}/f.pdf`;

type Call = { step: string; value?: unknown };

// a fake database + storage: begin hands out names in batches, finish refuses while any is left
function fakeBackend(names: string[], options: { batch?: number; failBegin?: Error; failRemoveAt?: number; failFinish?: boolean } = {}) {
  const calls: Call[] = [];
  const present = new Set(names);
  let removeCalls = 0;
  let begun = false;
  const deps: ProfileDeletionDependencies = {
    async begin(actor, req) {
      calls.push({ step: 'begin', value: [actor, req.profileId, req.expectedVersion] });
      if (options.failBegin) throw options.failBegin;
      const resumed = begun;
      begun = true;
      const batch = [...present].sort().slice(0, options.batch ?? 200);
      return { objectNames: batch, more: present.size > batch.length, resumed };
    },
    async removeObjects(list) {
      removeCalls += 1;
      calls.push({ step: 'remove', value: list.length });
      if (options.failRemoveAt === removeCalls) throw new Error('storage down');
      list.forEach((name) => present.delete(name));
    },
    async finish(profileId) {
      calls.push({ step: 'finish', value: profileId });
      if (options.failFinish || present.size > 0) throw new Error('storage_object_present');
      return 'deleted';
    },
  };
  return { deps, calls, present };
}

describe('parseDeleteProfileRequest', () => {
  it('accepts a profile id and a version, lower-casing the id', () => {
    expect(parseDeleteProfileRequest(JSON.stringify({ profileId: PROFILE.toUpperCase(), expectedVersion: 3 }))).toEqual(request);
  });

  it('ignores anything else the client sends (no paths)', () => {
    expect(parseDeleteProfileRequest(JSON.stringify({ ...request, path: `${OTHER}/x/y.pdf` }))).toEqual(request);
  });

  it('rejects bad ids, versions and bodies', () => {
    for (const body of [
      '',
      'not json',
      'null',
      '[]',
      JSON.stringify({ profileId: 'abc', expectedVersion: 1 }),
      JSON.stringify({ profileId: PROFILE }),
      JSON.stringify({ profileId: PROFILE, expectedVersion: 0 }),
      JSON.stringify({ profileId: PROFILE, expectedVersion: 1.5 }),
      JSON.stringify({ profileId: PROFILE, expectedVersion: '3' }),
      JSON.stringify({ profileId: PROFILE, expectedVersion: 2147483648 }),
      JSON.stringify({ profileId: PROFILE, expectedVersion: 1, pad: 'x'.repeat(1100) }),
    ]) {
      expect(parseDeleteProfileRequest(body)).toBeNull();
    }
  });
});

describe('isObjectOfProfile', () => {
  it('accepts objects in the profile\'s own folder, including folder markers', () => {
    expect(isObjectOfProfile(file(1), PROFILE)).toBe(true);
    expect(isObjectOfProfile(`${PROFILE}/abcdefgh/.emptyFolderPlaceholder`, PROFILE)).toBe(true);
  });

  it('refuses anything outside it', () => {
    for (const name of [
      `${OTHER}/abcdefgh/f.pdf`,
      `${PROFILE}`,
      `${PROFILE}/`,
      `${PROFILE}/../${OTHER}/f.pdf`,
      `${PROFILE}/./f.pdf`,
      `${PROFILE}//f.pdf`,
      `${PROFILE}/a\\b`,
      `x${PROFILE}/abcdefgh/f.pdf`,
      `${PROFILE}/${'a'.repeat(1100)}`,
      null,
      42,
    ]) {
      expect(isObjectOfProfile(name, PROFILE)).toBe(false);
    }
  });
});

describe('codeFromRpcError and statusFor', () => {
  it('reads the database codes', () => {
    expect(codeFromRpcError({ message: 'not_found' })).toBe('not_found');
    expect(codeFromRpcError({ message: 'not_allowed' })).toBe('not_allowed');
    expect(codeFromRpcError({ message: 'stale_record' })).toBe('stale_record');
    expect(codeFromRpcError({ message: 'validation:Choose a profile.' })).toBe('validation');
    expect(codeFromRpcError({ message: 'storage_object_present' })).toBe('unknown');
  });

  it('uses the same statuses as delete-document', () => {
    expect([statusFor('validation'), statusFor('auth'), statusFor('not_allowed'), statusFor('not_found')]).toEqual([400, 401, 403, 404]);
    expect([statusFor('stale_record'), statusFor('deletion_incomplete'), statusFor('unknown')]).toEqual([409, 503, 500]);
  });
});

describe('runProfileDeletion', () => {
  it('removes every file, then deletes the profile', async () => {
    const { deps, calls, present } = fakeBackend([file(1), file(2), `${PROFILE}/abcdefgh/.emptyFolderPlaceholder`]);
    const outcome = await runProfileDeletion(deps, ACTOR, request);
    expect(outcome).toEqual({ ok: true, resumed: false, finished: 'deleted', rounds: 1 });
    expect(present.size).toBe(0);
    expect(calls.map((c) => c.step)).toEqual(['begin', 'remove', 'finish']);
    expect(calls[0].value).toEqual([ACTOR, PROFILE, 3]);
  });

  it('a profile without files is deleted without calling Storage', async () => {
    const { deps, calls } = fakeBackend([]);
    expect((await runProfileDeletion(deps, ACTOR, request)).ok).toBe(true);
    expect(calls.map((c) => c.step)).toEqual(['begin', 'finish']);
  });

  it('removes at most 100 objects per Storage call', async () => {
    const names = Array.from({ length: 250 }, (_, i) => file(i));
    const { deps, calls } = fakeBackend(names, { batch: 500 });
    expect((await runProfileDeletion(deps, ACTOR, request)).ok).toBe(true);
    const removes = calls.filter((c) => c.step === 'remove').map((c) => c.value);
    expect(removes).toEqual([REMOVE_BATCH, REMOVE_BATCH, 50]);
  });

  it('asks the database again while it reports more names (same request)', async () => {
    const names = Array.from({ length: 5 }, (_, i) => file(i));
    const { deps, calls } = fakeBackend(names, { batch: 2 });
    const outcome = await runProfileDeletion(deps, ACTOR, request);
    expect(outcome).toEqual({ ok: true, resumed: false, finished: 'deleted', rounds: 3 });
    const begins = calls.filter((c) => c.step === 'begin').map((c) => c.value);
    expect(begins).toEqual([[ACTOR, PROFILE, 3], [ACTOR, PROFILE, 3], [ACTOR, PROFILE, 3]]);
  });

  it('reports the database refusal and changes nothing when begin fails first', async () => {
    for (const [message, code] of [
      ['not_allowed', 'not_allowed'],
      ['not_found', 'not_found'],
      ['stale_record', 'stale_record'],
      ['validation:Choose a profile.', 'validation'],
    ] as const) {
      const { deps, calls } = fakeBackend([file(1)], { failBegin: new RpcError(message) });
      expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code, step: 'begin' });
      expect(calls.map((c) => c.step)).toEqual(['begin']);
    }
    const network = fakeBackend([file(1)], { failBegin: new Error('fetch failed') });
    expect(await runProfileDeletion(network.deps, ACTOR, request)).toEqual({ ok: false, code: 'unknown', step: 'begin' });
  });

  it('never removes an object outside the profile folder', async () => {
    const { deps, calls } = fakeBackend([file(1), `${OTHER}/abcdefgh/f.pdf`]);
    expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code: 'unknown', step: 'path' });
    expect(calls.some((c) => c.step === 'remove')).toBe(false);
  });

  it('a Storage failure leaves the deletion incomplete (503) and does not finish', async () => {
    const { deps, calls } = fakeBackend([file(1)], { failRemoveAt: 1 });
    expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code: 'deletion_incomplete', step: 'storage' });
    expect(calls.some((c) => c.step === 'finish')).toBe(false);
  });

  it('a refused finish leaves the deletion incomplete (503)', async () => {
    const { deps } = fakeBackend([file(1)], { failFinish: true });
    expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code: 'deletion_incomplete', step: 'finish' });
  });

  it('a later begin failure is reported as incomplete, not as the original refusal', async () => {
    const backend = fakeBackend([file(1), file(2), file(3)], { batch: 1 });
    let begins = 0;
    const deps: ProfileDeletionDependencies = {
      ...backend.deps,
      async begin(actor, req) {
        begins += 1;
        if (begins === 2) throw new RpcError('not_found');
        return backend.deps.begin(actor, req);
      },
    };
    expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code: 'deletion_incomplete', step: 'begin' });
  });

  it('sending the same request again finishes an interrupted deletion', async () => {
    const backend = fakeBackend([file(1), file(2)], { failRemoveAt: 1 });
    expect((await runProfileDeletion(backend.deps, ACTOR, request)).ok).toBe(false);
    const outcome = await runProfileDeletion(backend.deps, ACTOR, request);
    expect(outcome).toEqual({ ok: true, resumed: true, finished: 'deleted', rounds: 1 });
    expect(backend.present.size).toBe(0);
  });

  it('gives up after a bounded number of rounds', async () => {
    const deps: ProfileDeletionDependencies = {
      begin: async () => ({ objectNames: [], more: true, resumed: false }),
      removeObjects: async () => undefined,
      finish: async () => 'deleted',
    };
    expect(await runProfileDeletion(deps, ACTOR, request)).toEqual({ ok: false, code: 'deletion_incomplete', step: 'rounds' });
    expect(MAX_ROUNDS).toBeGreaterThan(1);
  });
});
