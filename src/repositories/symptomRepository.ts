import { DATA_SOURCE } from '../config/dataSource';
import type { Symptom, SymptomInput } from '../models/Symptom';
import { demoSymptomRepository } from './demo/demoSymptomRepository';
import { supabaseSymptomRepository } from './supabase/supabaseSymptomRepository';

/** The symptom diary of one profile (FR10). The caller must have access to the profile. */
export type SymptomRepository = {
  /** Newest first. */
  list(profileId: string): Promise<Symptom[]>;
  get(profileId: string, id: string): Promise<Symptom>;
  create(profileId: string, input: SymptomInput): Promise<Symptom>;
  /** Throws `stale_record` if the entry changed or was deleted since `expectedVersion` was loaded. */
  update(profileId: string, id: string, expectedVersion: number, input: SymptomInput): Promise<Symptom>;
  remove(profileId: string, id: string, expectedVersion: number): Promise<void>;
};

// Demo data by default; Supabase when EXPO_PUBLIC_DATA_SOURCE=supabase (see src/config/dataSource.ts).
export const symptomRepository: SymptomRepository = DATA_SOURCE === 'supabase' ? supabaseSymptomRepository : demoSymptomRepository;
