import { File } from 'expo-file-system';

import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import { validateVoice } from '../../models/voiceDiary';
import type { VoiceDiaryRepository } from '../voiceDiaryRepository';
import { supabaseSymptomRepository } from './supabaseSymptomRepository';
import { unwrap } from './supabaseErrors';

const bucket = () => getSupabase().storage.from('symptom-voice');
const path = (profileId: string, id: string) => `${profileId}/${id}/voice.m4a`;
export const supabaseVoiceDiaryRepository: VoiceDiaryRepository = {
  async get(profileId, id) {
    await requireUserId();
    await supabaseSymptomRepository.get(profileId, id);
    const files = unwrap(await bucket().list(`${profileId}/${id}`, { search: 'voice.m4a' }));
    if (!files?.some((file) => file.name === 'voice.m4a')) return null;
    // Short-lived playback URL; never persisted in the diary or exported.
    const data = unwrap(await bucket().createSignedUrl(path(profileId, id), 300));
    if (!data) throw new AppError('unknown');
    return { uri: data.signedUrl };
  },
  async save(profileId, id, uri, seconds) {
    await requireUserId();
    const file = new File(uri);
    const error = validateVoice(seconds, file.size);
    if (error) throw new AppError('validation', error);
    unwrap(await bucket().upload(path(profileId, id), await file.arrayBuffer(), { contentType: 'audio/mp4', upsert: true }));
    // Playback fetches a fresh signed URL. Do not report failure after a successful upload.
    return { uri: path(profileId, id) };
  },
  async remove(profileId, id) {
    await requireUserId();
    unwrap(await bucket().remove([path(profileId, id)]));
  },
};
