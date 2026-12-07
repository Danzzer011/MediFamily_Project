import { getSupabase, requireUserId } from '../../config/supabase';
import type { Appointment, AppointmentInput } from '../../models/Appointment';
import { AppError } from '../../models/errors';
import type { AppointmentRepository } from '../appointmentRepository';
import { unwrap } from './supabaseErrors';

const TABLE = 'appointments';
const COLUMNS = 'id, profile_id, version, created_at, updated_at, doctor_name, starts_at, location, notes, status';

type AppointmentRow = {
  id: string;
  profile_id: string;
  version: number;
  created_at: string;
  updated_at: string;
  doctor_name: string;
  starts_at: string;
  location: string | null;
  notes: string | null;
  status: Appointment['status'];
};

function toAppointment(row: AppointmentRow): Appointment {
  return {
    id: row.id, profileId: row.profile_id, version: row.version,
    createdAt: row.created_at, updatedAt: row.updated_at,
    doctorName: row.doctor_name, startsAt: row.starts_at,
    location: row.location, notes: row.notes, status: row.status,
  };
}

function fields(input: AppointmentInput) {
  return {
    doctor_name: input.doctorName.trim(),
    starts_at: input.startsAt,
    location: input.location,
    notes: input.notes,
    status: input.status,
  };
}

// The RPC takes the record ID. Check the caller's requested profile too.
async function requireScopedAppointment(profileId: string, id: string) {
  await requireUserId();
  const row = unwrap(await getSupabase().from(TABLE).select('id').eq('profile_id', profileId).eq('id', id).maybeSingle());
  if (!row) throw new AppError('stale_record');
}

export const supabaseAppointmentRepository: AppointmentRepository = {
  async list(profileId) {
    await requireUserId();
    const rows = unwrap(await getSupabase().from(TABLE).select(COLUMNS).eq('profile_id', profileId).order('starts_at'));
    return ((rows ?? []) as AppointmentRow[]).map(toAppointment);
  },

  async create(profileId, input) {
    await requireUserId();
    const row = unwrap(await getSupabase().from(TABLE).insert({profile_id: profileId, ...fields(input)}).select(COLUMNS).single());
    return toAppointment(row as AppointmentRow);
  },

  async update(profileId, id, expectedVersion, input) {
    await requireScopedAppointment(profileId, id);
    const values = fields(input);
    const row = unwrap(await getSupabase().rpc('update_appointment', {
      p_appointment_id: id,
      p_expected_version: expectedVersion,
      p_doctor_name: values.doctor_name,
      p_starts_at: values.starts_at,
      p_location: values.location,
      p_notes: values.notes,
      p_status: values.status,
    }));
    return toAppointment(row as AppointmentRow);
  },

  async remove(profileId, id, expectedVersion) {
    await requireScopedAppointment(profileId, id);
    unwrap(await getSupabase().rpc('delete_appointment', {p_appointment_id: id, p_expected_version: expectedVersion}));
  },
};
