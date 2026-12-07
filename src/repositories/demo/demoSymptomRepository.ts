// DEMONSTRATION DATA — see demoDatabase.ts.
import { AppError } from '../../models/errors';
import type { Symptom } from '../../models/Symptom';
import type { SymptomRepository } from '../symptomRepository';
import { demoRequest, findAccessibleProfile, newDemoId, nowIso, removeWhere, requireDemoAccount } from './demoDatabase';

const DAY = 24 * 60 * 60 * 1000;

// Made-up entries for the demo profile, dated relative to today so the date filters have something to show.
function demo(n: number, daysAgo: number, name: string, severity: number, durationMinutes: number, bodyArea: Symptom['bodyArea'] = null, notes: string | null = null): Symptom {
  const startedAt = new Date(Date.now() - daysAgo * DAY - 60 * 60 * 1000).toISOString();
  return { id: `demo-symptom-${n}`, version: 1, createdAt: startedAt, updatedAt: startedAt, profileId: 'demo-profile-father', name, severity, startedAt, durationMinutes, notes, bodyArea };
}

const symptoms: Symptom[] = [
  demo(1, 0, 'Headache', 6, 90, 'head', 'Started after lunch.'),
  demo(2, 1, 'Dizziness', 4, 20),
  demo(3, 3, 'Headache', 3, 45, 'head'),
  demo(4, 5, 'Fatigue', 5, 240),
  demo(5, 12, 'Headache', 7, 120, 'head'),
  demo(6, 40, 'Cough', 2, 30, 'chest'),
  demo(7, 2, 'Back pain', 5, 180, 'lower-back'),
  demo(8, 9, 'Knee pain', 4, 60, 'right-leg'),
];

// Checks the caller may use the profile, like row-level security would.
function checkAccess(profileId: string) {
  findAccessibleProfile(profileId, requireDemoAccount().id);
}

function findCurrent(profileId: string, id: string, expectedVersion: number): Symptom {
  const found = symptoms.find((s) => s.id === id && s.profileId === profileId);
  if (!found || found.version !== expectedVersion) throw new AppError('stale_record');
  return found;
}

export const demoSymptomRepository: SymptomRepository = {
  async list(profileId) {
    await demoRequest('read');
    checkAccess(profileId);
    return symptoms
      .filter((s) => s.profileId === profileId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((s) => ({ ...s }));
  },

  async get(profileId, id) {
    await demoRequest('read');
    checkAccess(profileId);
    const found = symptoms.find((s) => s.id === id && s.profileId === profileId);
    if (!found) throw new AppError('not_found', 'This symptom entry no longer exists.');
    return { ...found };
  },

  async create(profileId, input) {
    await demoRequest('write');
    checkAccess(profileId);
    const time = nowIso();
    const created: Symptom = { ...input, id: newDemoId('symptom'), version: 1, createdAt: time, updatedAt: time, profileId };
    symptoms.push(created);
    return { ...created };
  },

  async update(profileId, id, expectedVersion, input) {
    await demoRequest('write');
    checkAccess(profileId);
    const existing = findCurrent(profileId, id, expectedVersion);
    Object.assign(existing, input, { version: existing.version + 1, updatedAt: nowIso() });
    return { ...existing };
  },

  async remove(profileId, id, expectedVersion) {
    await demoRequest('write');
    checkAccess(profileId);
    findCurrent(profileId, id, expectedVersion);
    removeWhere(symptoms, (s) => s.id === id);
  },
};
