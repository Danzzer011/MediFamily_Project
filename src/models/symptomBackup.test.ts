import { expect, test } from '@jest/globals';
import type { Symptom } from './Symptom';
import { buildSymptomBackup } from './symptomBackup';

const symptom: Symptom = {
  id: 's1', profileId: 'p1', version: 1, createdAt: '', updatedAt: '',
  name: 'Synthetic headache', severity: 3, startedAt: '2026-12-07T10:00:00Z',
  durationMinutes: 20, notes: 'Synthetic notes: "hello"\nمرحبا', bodyArea: 'head',
};
test('exports all diary fields with readable Unicode and a safe filename', () => {
  const backup = buildSymptomBackup({ id: 'p1', name: 'Demo person', timeZone: 'Africa/Cairo' }, [symptom], new Date('2026-12-07T12:00:00Z'));
  const data = JSON.parse(backup.json);
  expect(data.formatVersion).toBe(1);
  expect(data.entries).toEqual([{ id: 's1', name: symptom.name, severity: 3, startedAt: symptom.startedAt, durationMinutes: 20, notes: symptom.notes, bodyArea: 'head' }]);
  expect(data.profile.timeZone).toBe('Africa/Cairo');
  expect(backup.name).toBe('MediFamily-symptom-diary-2026-12-07T12-00-00-000Z.json');
});
test('excludes other profiles, extra profile health data, and storage/auth fields', () => {
  const profile = { id: 'p1', name: 'Demo', timeZone: 'UTC', medicalHistory: 'excluded' };
  const extra = { ...symptom, signedUrl: 'private', accessToken: 'secret' };
  const data = JSON.parse(buildSymptomBackup(profile, [extra, { ...symptom, profileId: 'other' }]).json);
  expect(data.entries).toHaveLength(1);
  expect(data.entries[0]).not.toHaveProperty('signedUrl');
  expect(data.entries[0]).not.toHaveProperty('accessToken');
  expect(data.entries[0]).not.toHaveProperty('version');
  expect(data.profile).not.toHaveProperty('medicalHistory');
});
test('an empty diary is still a valid backup', () => {
  expect(JSON.parse(buildSymptomBackup({ id: 'p1', name: 'Demo', timeZone: 'UTC' }, []).json).entries).toEqual([]);
});
