import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';

import { AppError } from '../../models/errors';
import { validateVoice } from '../../models/voiceDiary';
import type { VoiceDiaryRepository } from '../voiceDiaryRepository';
import { demoSymptomRepository } from './demoSymptomRepository';
import { requireDemoAccount } from './demoDatabase';

function key(profileId: string, id: string) {
  return `voice-diary:${requireDemoAccount().id}:${profileId}:${id}`;
}
export const demoVoiceDiaryRepository: VoiceDiaryRepository = {
  async get(profileId, id) {
    await demoSymptomRepository.get(profileId, id);
    const uri = await AsyncStorage.getItem(key(profileId, id));
    return uri && new File(uri).exists ? { uri } : null;
  },
  // Demo notes already live on this device, so there is nothing to download or clean up.
  open(profileId, id) {
    return demoVoiceDiaryRepository.get(profileId, id);
  },
  release() {},
  async closeForDeletion() {},
  async save(profileId, id, uri, seconds) {
    await demoSymptomRepository.get(profileId, id);
    const source = new File(uri);
    const error = validateVoice(seconds, source.size);
    if (error) throw new AppError('validation', error);
    const old = await AsyncStorage.getItem(key(profileId, id));
    const directory = new Directory(Paths.document, 'symptom-voice');
    directory.create({ idempotent: true, intermediates: true });
    const target = new File(directory, `${Date.now()}-${Math.random().toString(36).slice(2)}.m4a`);
    source.copy(target);
    try { await AsyncStorage.setItem(key(profileId, id), target.uri); }
    catch (error) { target.delete(); throw error; }
    // The replacement is durable before the previous file is removed.
    try { if (old && new File(old).exists) new File(old).delete(); } catch { /* Replacement is already saved. */ }
    return { uri: target.uri };
  },
  async remove(profileId, id) {
    await demoSymptomRepository.get(profileId, id);
    const storageKey = key(profileId, id);
    const uri = await AsyncStorage.getItem(storageKey);
    if (uri && new File(uri).exists) new File(uri).delete();
    await AsyncStorage.removeItem(storageKey);
  },
};
