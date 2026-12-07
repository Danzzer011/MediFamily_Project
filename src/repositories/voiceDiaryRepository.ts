import { DATA_SOURCE } from '../config/dataSource';
import type { VoiceNote } from '../models/voiceDiary';
import { demoVoiceDiaryRepository } from './demo/demoVoiceDiaryRepository';
import { supabaseVoiceDiaryRepository } from './supabase/supabaseVoiceDiaryRepository';

export type VoiceDiaryRepository = {
  get(profileId: string, symptomId: string): Promise<VoiceNote | null>;
  save(profileId: string, symptomId: string, uri: string, seconds: number): Promise<VoiceNote>;
  remove(profileId: string, symptomId: string): Promise<void>;
};
export const voiceDiaryRepository: VoiceDiaryRepository = DATA_SOURCE === 'supabase' ? supabaseVoiceDiaryRepository : demoVoiceDiaryRepository;
