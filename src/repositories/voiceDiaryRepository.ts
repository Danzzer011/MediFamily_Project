import { DATA_SOURCE } from '../config/dataSource';
import type { VoiceNote } from '../models/voiceDiary';
import { demoVoiceDiaryRepository } from './demo/demoVoiceDiaryRepository';
import { supabaseVoiceDiaryRepository } from './supabase/supabaseVoiceDiaryRepository';

export type VoiceDiaryRepository = {
  /** Whether the entry has a note. The returned value is not for playing: use open. */
  get(profileId: string, symptomId: string): Promise<VoiceNote | null>;
  /** A file on this device to play. Access is checked every time. Call release when done with it. */
  open(profileId: string, symptomId: string): Promise<VoiceNote | null>;
  release(uri: string): void;
  /** Called before an entry is deleted, so an upload that is still running cannot leave a file behind. */
  closeForDeletion(profileId: string, symptomId: string, version: number): Promise<void>;
  save(profileId: string, symptomId: string, uri: string, seconds: number): Promise<VoiceNote>;
  remove(profileId: string, symptomId: string): Promise<void>;
};
export const voiceDiaryRepository: VoiceDiaryRepository = DATA_SOURCE === 'supabase' ? supabaseVoiceDiaryRepository : demoVoiceDiaryRepository;
