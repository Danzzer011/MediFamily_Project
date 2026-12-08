import { describe, expect, it, jest } from '@jest/globals';

import type { Symptom } from '../../models/Symptom';
import { deleteSymptom } from './deleteSymptom';

function repositories(currentVersion: number) {
  const calls: string[] = [];
  const symptoms = {
    get: jest.fn(async () => ({ version: currentVersion }) as Symptom),
    remove: jest.fn(async () => {
      calls.push('entry');
    }),
  };
  const voice = {
    closeForDeletion: jest.fn(async () => {
      calls.push('close');
    }),
    remove: jest.fn(async () => {
      calls.push('voice');
    }),
  };
  return { calls, symptoms, voice };
}

describe('deleting a symptom', () => {
  it('closes uploads, then removes the voice note, then the entry', async () => {
    const { calls, symptoms, voice } = repositories(2);
    await deleteSymptom(symptoms, voice, 'p', { id: 's', version: 2 });
    expect(calls).toEqual(['close', 'voice', 'entry']);
  });

  it('keeps the voice note when the entry changed meanwhile', async () => {
    const { calls, symptoms, voice } = repositories(3);
    await deleteSymptom(symptoms, voice, 'p', { id: 's', version: 2 });
    expect(calls).toEqual(['entry']);
  });

  it('keeps the entry when the voice note cannot be removed', async () => {
    const { symptoms, voice } = repositories(1);
    voice.remove.mockRejectedValueOnce(new Error('offline'));
    await expect(deleteSymptom(symptoms, voice, 'p', { id: 's', version: 1 })).rejects.toThrow('offline');
    expect(symptoms.remove).not.toHaveBeenCalled();
  });
});
