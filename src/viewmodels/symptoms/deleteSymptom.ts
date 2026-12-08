import type { Symptom } from '../../models/Symptom';
import type { SymptomRepository } from '../../repositories/symptomRepository';
import type { VoiceDiaryRepository } from '../../repositories/voiceDiaryRepository';

// Deleting an entry also deletes its voice note, so no health audio is left behind.
// The note goes first: once the entry is gone, the storage rules no longer let anyone reach the file.
// Before that, the entry is closed to uploads, so a recording still being sent from another phone
// is refused and does not land after the cleanup.
// If someone else changed the entry meanwhile, the note is kept and the delete below reports it.
export async function deleteSymptom(
  symptoms: Pick<SymptomRepository, 'get' | 'remove'>,
  voice: Pick<VoiceDiaryRepository, 'closeForDeletion' | 'remove'>,
  profileId: string,
  entry: Pick<Symptom, 'id' | 'version'>,
): Promise<void> {
  const current = await symptoms.get(profileId, entry.id);
  if (current.version === entry.version) {
    await voice.closeForDeletion(profileId, entry.id, entry.version);
    await voice.remove(profileId, entry.id);
  }
  await symptoms.remove(profileId, entry.id, entry.version);
}
