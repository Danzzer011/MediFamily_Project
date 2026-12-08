import { describe, expect, it, jest } from '@jest/globals';

import { supabaseSymptomRepository } from './supabaseSymptomRepository';

const mockCalls: string[] = [];
jest.mock('../../config/supabase', () => ({
  getSupabase: () => ({
    rpc: async (name: string) => {
      mockCalls.push('rpc:' + name);
      return { data: null, error: null };
    },
    get storage(): never {
      throw new Error('symptom deletion must not touch Storage');
    },
  }),
}));

describe('supabaseSymptomRepository.remove', () => {
  it('needs only delete_symptom: no voice function, table or bucket', async () => {
    await supabaseSymptomRepository.remove('profile', 'symptom', 1);
    expect(mockCalls).toEqual(['rpc:delete_symptom']);
  });
});
