import { getSupabase } from '../../config/supabase';
import { AppError } from '../../models/errors';
import { isBodyArea, type Symptom, type SymptomInput } from '../../models/Symptom';
import type { SymptomRepository } from '../symptomRepository';
import { unwrap } from './supabaseErrors';

// One row of the symptoms table (supabase/migrations/20261207000000_symptoms.sql).
type SymptomRow = {
  id: string;
  profile_id: string;
  version: number;
  created_at: string;
  updated_at: string;
  name: string;
  severity: number;
  started_at: string;
  duration_minutes: number;
  notes: string | null;
  body_area: string | null;
};

const COLUMNS = 'id, profile_id, version, created_at, updated_at, name, severity, started_at, duration_minutes, notes, body_area';

// snake_case database row -> the app's Symptom model
function toSymptom(row: SymptomRow): Symptom {
  return {
    id: row.id,
    profileId: row.profile_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    name: row.name,
    severity: row.severity,
    // the database writes "+00:00"; the app sorts timestamps as text, so use one format
    startedAt: new Date(row.started_at).toISOString(),
    durationMinutes: row.duration_minutes,
    notes: row.notes,
    bodyArea: isBodyArea(row.body_area) ? row.body_area : null,
  };
}

// Row-level security decides who may read or add; changes and deletions go through
// server functions that also check the version.
export const supabaseSymptomRepository: SymptomRepository = {
  async list(profileId) {
    const rows = unwrap(
      await getSupabase().from('symptoms').select(COLUMNS).eq('profile_id', profileId).order('started_at', { ascending: false }),
    ) as SymptomRow[];
    return rows.map(toSymptom);
  },

  async get(profileId, id) {
    const row = unwrap(
      await getSupabase().from('symptoms').select(COLUMNS).eq('profile_id', profileId).eq('id', id).maybeSingle(),
    ) as SymptomRow | null;
    if (!row) throw new AppError('not_found', 'This symptom entry no longer exists.');
    return toSymptom(row);
  },

  async create(profileId, input: SymptomInput) {
    const row = unwrap(
      await getSupabase()
        .from('symptoms')
        .insert({
          profile_id: profileId,
          name: input.name,
          severity: input.severity,
          started_at: input.startedAt,
          duration_minutes: input.durationMinutes,
          notes: input.notes,
          body_area: input.bodyArea,
        })
        .select(COLUMNS)
        .single(),
    ) as SymptomRow;
    return toSymptom(row);
  },

  async update(profileId, id, expectedVersion, input) {
    const row = unwrap(
      await getSupabase().rpc('update_symptom', {
        p_profile_id: profileId,
        p_symptom_id: id,
        p_expected_version: expectedVersion,
        p_name: input.name,
        p_severity: input.severity,
        p_started_at: input.startedAt,
        p_duration_minutes: input.durationMinutes,
        p_notes: input.notes,
        p_body_area: input.bodyArea,
      }),
    ) as SymptomRow;
    return toSymptom(row);
  },

  async remove(profileId, id, expectedVersion) {
    unwrap(
      await getSupabase().rpc('delete_symptom', {
        p_profile_id: profileId,
        p_symptom_id: id,
        p_expected_version: expectedVersion,
      }),
    );
  },
};
