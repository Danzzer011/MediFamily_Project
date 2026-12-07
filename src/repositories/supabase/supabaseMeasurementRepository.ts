import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import { validateMeasurementInput, type Measurement, type MeasurementInput, type MeasurementType } from '../../models/Measurement';
import type { MeasurementRepository } from '../measurementRepository';
import { unwrap } from './supabaseErrors';

const TABLE = 'health_measurements';
const COLUMNS = 'id, profile_id, version, created_at, updated_at, measurement_type, measured_at, value, systolic, diastolic, unit';

const DATABASE_TYPES = {
  'blood pressure': 'blood_pressure',
  'blood glucose': 'blood_glucose',
  weight: 'weight',
} as const;

type DatabaseType = (typeof DATABASE_TYPES)[MeasurementType];

const MODEL_TYPES: Record<DatabaseType, MeasurementType> = {
  blood_pressure: 'blood pressure',
  blood_glucose: 'blood glucose',
  weight: 'weight',
};

type Reading =
  | { measurement_type: 'blood_pressure'; value: null; systolic: number; diastolic: number }
  | { measurement_type: 'blood_glucose' | 'weight'; value: number; systolic: null; diastolic: null };

type MeasurementRow = Reading & {
  id: string;
  profile_id: string;
  version: number;
  created_at: string;
  updated_at: string;
  measured_at: string;
  unit: Measurement['unit'];
};

function toMeasurement(row: MeasurementRow): Measurement {
  return {
    id: row.id, profileId: row.profile_id, version: row.version,
    createdAt: row.created_at, updatedAt: row.updated_at,
    type: MODEL_TYPES[row.measurement_type], measuredAt: row.measured_at,
    value: row.measurement_type === 'blood_pressure' ? row.systolic : row.value,
    diastolic: row.diastolic, unit: row.unit,
  };
}

function fields(input: MeasurementInput) {
  const problem = validateMeasurementInput(input);
  if (problem) throw new AppError('validation', problem);
  const pressure = input.type === 'blood pressure';
  return {
    measurement_type: DATABASE_TYPES[input.type],
    measured_at: input.measuredAt,
    value: pressure ? null : input.value,
    systolic: pressure ? input.value : null,
    diastolic: input.diastolic,
    unit: input.unit,
  };
}

async function requireScopedMeasurement(profileId: string, id: string) {
  await requireUserId();
  const row = unwrap(await getSupabase().from(TABLE).select('id').eq('profile_id', profileId).eq('id', id).maybeSingle());
  if (!row) throw new AppError('stale_record');
}

export const supabaseMeasurementRepository: MeasurementRepository = {
  async list(profileId) {
    await requireUserId();
    const rows = unwrap(await getSupabase().from(TABLE).select(COLUMNS).eq('profile_id', profileId).order('measured_at', {ascending: false}));
    return ((rows ?? []) as MeasurementRow[]).map(toMeasurement);
  },

  async create(profileId, input) {
    await requireUserId();
    const row = unwrap(await getSupabase().from(TABLE).insert({profile_id: profileId, ...fields(input)}).select(COLUMNS).single());
    return toMeasurement(row as MeasurementRow);
  },

  async update(profileId, id, expectedVersion, input) {
    await requireScopedMeasurement(profileId, id);
    const values = fields(input);
    const row = unwrap(await getSupabase().rpc('update_measurement', {
      p_measurement_id: id,
      p_expected_version: expectedVersion,
      p_measurement_type: values.measurement_type,
      p_measured_at: values.measured_at,
      p_value: values.value,
      p_systolic: values.systolic,
      p_diastolic: values.diastolic,
      p_unit: values.unit,
    }));
    return toMeasurement(row as MeasurementRow);
  },

  async remove(profileId, id, expectedVersion) {
    await requireScopedMeasurement(profileId, id);
    unwrap(await getSupabase().rpc('delete_measurement', {p_measurement_id: id, p_expected_version: expectedVersion}));
  },
};
