import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { supabaseVoiceDiaryRepository } from './supabaseVoiceDiaryRepository';

const mockList = jest.fn<() => Promise<{ data: { name: string }[]; error: null }>>();
const mockDownload = jest.fn<(url: string, target: unknown, options: { headers: Record<string, string> }) => Promise<{ uri: string }>>();
const mockSignedUrl = jest.fn();

jest.mock('../../config/supabase', () => ({
  requireUserId: async () => 'user',
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) },
    storage: { from: () => ({ list: mockList, createSignedUrl: mockSignedUrl }) },
  }),
}));
jest.mock('./supabaseSymptomRepository', () => ({ supabaseSymptomRepository: { get: async () => ({}) } }));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'cache' },
  File: class {
    static downloadFileAsync(url: string, target: unknown, options: { headers: Record<string, string> }) {
      return mockDownload(url, target, options);
    }
    uri = 'file:///cache/voice.m4a';
    exists = false;
    delete() {}
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockResolvedValue({ data: [{ name: 'voice.m4a' }], error: null });
  mockDownload.mockResolvedValue({ uri: 'file:///cache/voice.m4a' });
});

describe('playing a voice note', () => {
  it('downloads with the login of the user and never makes a link', async () => {
    await expect(supabaseVoiceDiaryRepository.open('p', 's')).resolves.toEqual({ uri: 'file:///cache/voice.m4a' });
    const [url, , options] = mockDownload.mock.calls[0];
    expect(url).toContain('/storage/v1/object/authenticated/symptom-voice/p/s/voice.m4a');
    expect(options.headers.Authorization).toBe('Bearer test-token');
    expect(mockSignedUrl).not.toHaveBeenCalled();
  });

  it('downloads nothing when there is no note', async () => {
    mockList.mockResolvedValue({ data: [], error: null });
    await expect(supabaseVoiceDiaryRepository.open('p', 's')).resolves.toBeNull();
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('shows a clear message when access is refused', async () => {
    mockDownload.mockRejectedValue(new Error('403'));
    await expect(supabaseVoiceDiaryRepository.open('p', 's')).rejects.toThrow('could not be downloaded');
  });
});
