import type { FamilyProfile } from './FamilyProfile';
import type { Symptom } from './Symptom';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export type DiaryBackup = { name: string; json: string };

// Explicit fields keep storage paths, signed audio URLs and unrelated health data out.
export function buildSymptomBackup(profile: Pick<FamilyProfile, 'id' | 'name' | 'timeZone'>, symptoms: Symptom[], now = new Date()): DiaryBackup {
  const entries = symptoms.filter((s) => s.profileId === profile.id).map((s) => ({
    id: s.id, name: s.name, severity: s.severity, startedAt: s.startedAt,
    durationMinutes: s.durationMinutes, bodyArea: s.bodyArea, notes: s.notes,
  }));
  return {
    name: `MediFamily-symptom-diary-${now.toISOString().replace(/[:.]/g, '-')}.json`,
    json: JSON.stringify({ formatVersion: 1, exportedAt: now.toISOString(), profile: { id: profile.id, name: profile.name, timeZone: profile.timeZone }, entries }, null, 2),
  };
}
