import { File, Paths } from 'expo-file-system';

import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import { validateVoice } from '../../models/voiceDiary';
import type { VoiceDiaryRepository } from '../voiceDiaryRepository';
import { supabaseSymptomRepository } from './supabaseSymptomRepository';
import { SESSION_ENDED_MESSAGE, toSupabaseAppError, unwrap } from './supabaseErrors';

// The voice migrations are applied separately from the symptoms one. Where they are not there yet,
// there can be no recordings, so deleting an entry must not be blocked.
const NO_SUCH_FUNCTION = 'PGRST202';
const NO_SUCH_BUCKET = /bucket not found/i;
const bucket = () => getSupabase().storage.from('symptom-voice');
const path = (profileId: string, id: string) => `${profileId}/${id}/voice.m4a`;
export const supabaseVoiceDiaryRepository: VoiceDiaryRepository = {
  async get(profileId, id) {
    await requireUserId();
    await supabaseSymptomRepository.get(profileId, id);
    const files = unwrap(await bucket().list(`${profileId}/${id}`, { search: 'voice.m4a' }));
    return files?.some((file) => file.name === 'voice.m4a') ? { uri: path(profileId, id) } : null;
  },
  // No signed links: a link keeps working for someone who has since lost access.
  // The file is fetched with the user's own login, so the storage rules are checked on every play.
  async open(profileId, id) {
    if (!(await supabaseVoiceDiaryRepository.get(profileId, id))) return null;
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new AppError('auth', SESSION_ENDED_MESSAGE);
    const target = new File(Paths.cache, `voice-${id}-${Date.now()}.m4a`);
    try {
      const file = await File.downloadFileAsync(
        `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/authenticated/symptom-voice/${path(profileId, id)}`,
        target,
        { headers: { Authorization: `Bearer ${token}`, apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '' }, idempotent: true },
      );
      return { uri: file.uri };
    } catch {
      supabaseVoiceDiaryRepository.release(target.uri);
      throw new AppError('unknown', 'The voice note could not be downloaded. Please try again.');
    }
  },
  release(uri) {
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch { /* The system may already have cleared the cache. */ }
  },
  async closeForDeletion(profileId, id, version) {
    await requireUserId();
    const { error } = await getSupabase().rpc('close_symptom_voice', { p_profile_id: profileId, p_symptom_id: id, p_expected_version: version });
    if (error && error.code !== NO_SUCH_FUNCTION) throw toSupabaseAppError(error);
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
    const { error } = await bucket().remove([path(profileId, id)]);
    if (error && !NO_SUCH_BUCKET.test(error.message)) throw toSupabaseAppError(error);
  },
};
