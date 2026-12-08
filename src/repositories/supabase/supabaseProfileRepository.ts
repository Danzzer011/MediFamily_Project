import { PROFILE_DELETION_STEP2 } from '../../config/dataSource';
import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import {
  BLOOD_TYPES,
  type BloodType,
  type EmergencyContact,
  type FamilyProfile,
  type HealthInformation,
  type ProfileBasicInput,
} from '../../models/FamilyProfile';
import { validateDateOfBirth, validateEmergencyContact, validateProfileName } from '../../models/validation';
import type { ProfileRepository } from '../profileRepository';
import { toProfileDeletionError } from './profileDeletionErrors';
import { unwrap } from './supabaseErrors';

// One row of the family_profiles table (see supabase/migrations).
type ProfileRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  creator_id: string;
  name: string;
  date_of_birth: string;
  blood_type: string | null;
  allergies: string | null;
  medical_conditions: string | null;
  past_surgeries: string | null;
  emergency_contacts: EmergencyContact[] | null;
  time_zone: string;
};

const PROFILE_COLUMNS =
  'id, version, created_at, updated_at, creator_id, name, date_of_birth, blood_type, allergies, medical_conditions, past_surgeries, emergency_contacts, time_zone';

// snake_case database row -> the app's FamilyProfile model
export function toFamilyProfile(row: ProfileRow): FamilyProfile {
  const bloodType = BLOOD_TYPES.includes(row.blood_type as BloodType) ? (row.blood_type as BloodType) : null;
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    creatorId: row.creator_id,
    name: row.name,
    dateOfBirth: row.date_of_birth,
    timeZone: row.time_zone,
    bloodType,
    allergies: row.allergies,
    medicalConditions: row.medical_conditions,
    pastSurgeries: row.past_surgeries,
    emergencyContacts: (row.emergency_contacts ?? []).map((c) => ({ name: c.name, phone: c.phone })),
  };
}

// The same rules as the forms; the database checks them again.
function checkBasicInput(input: ProfileBasicInput): void {
  const problem = validateProfileName(input.name) ?? validateDateOfBirth(input.dateOfBirth);
  if (problem) throw new AppError('validation', problem);
}

function checkHealthInformation(info: HealthInformation): void {
  for (const contact of info.emergencyContacts) {
    const problems = validateEmergencyContact(contact);
    if (problems.name || problems.phone) {
      throw new AppError('validation', 'Every emergency contact needs a name and a valid telephone number.');
    }
  }
}

function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
}

// Edits go through server functions that check the caller's access and the expected
// version and save in one locked step (FR09 outdated edits). The app cannot update or
// delete profile rows directly.
async function callProfileFunction(name: string, args: Record<string, unknown>): Promise<FamilyProfile> {
  const row = unwrap(await getSupabase().rpc(name, args)) as ProfileRow | null;
  if (!row) throw new AppError('unknown');
  return toFamilyProfile(row);
}

export const supabaseProfileRepository: ProfileRepository = {
  // Row-level security only returns profiles this account created or joined.
  async listAccessibleProfiles() {
    const userId = await requireUserId();
    const rows = unwrap(
      await getSupabase()
        .from('family_profiles')
        .select('id, name, date_of_birth, creator_id')
        .order('created_at', { ascending: true })
        .returns<Pick<ProfileRow, 'id' | 'name' | 'date_of_birth' | 'creator_id'>[]>(),
    ) ?? [];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      dateOfBirth: row.date_of_birth,
      isCreator: row.creator_id === userId,
    }));
  },

  async getProfile(profileId) {
    const row = unwrap(
      await getSupabase()
        .from('family_profiles')
        .select(PROFILE_COLUMNS)
        .eq('id', profileId)
        .maybeSingle<ProfileRow>(),
    );
    // hidden by row-level security or deleted
    if (!row) throw new AppError('not_found');
    return toFamilyProfile(row);
  },

  async createProfile(input) {
    checkBasicInput(input);
    await requireUserId();
    const row = unwrap(
      await getSupabase()
        .from('family_profiles')
        .insert({ name: input.name.trim(), date_of_birth: input.dateOfBirth.trim(), time_zone: deviceTimeZone() })
        .select(PROFILE_COLUMNS)
        .single<ProfileRow>(),
    );
    if (!row) throw new AppError('unknown');
    return toFamilyProfile(row);
  },

  async updateBasicInfo(profileId, expectedVersion, input) {
    checkBasicInput(input);
    return callProfileFunction('update_profile_basic', {
      p_profile_id: profileId,
      p_expected_version: expectedVersion,
      p_name: input.name.trim(),
      p_date_of_birth: input.dateOfBirth.trim(),
    });
  },

  async updateHealthInformation(profileId, expectedVersion, info) {
    checkHealthInformation(info);
    return callProfileFunction('update_profile_health', {
      p_profile_id: profileId,
      p_expected_version: expectedVersion,
      p_blood_type: info.bloodType,
      p_allergies: info.allergies,
      p_medical_conditions: info.medicalConditions,
      p_past_surgeries: info.pastSurgeries,
      p_emergency_contacts: info.emergencyContacts.map((c) => ({ name: c.name, phone: c.phone })),
    });
  },

  // Creator only, with the expected version (checked by the database).
  // Step 2 enabled (EXPO_PUBLIC_PROFILE_DELETION=enabled): the delete-profile Edge Function removes
  // the profile's files, then the profile with all its records. A 503 means the profile is already
  // hidden but not finished; the user sends the same request again (never repeated automatically).
  // Otherwise step 1 only: the profile is hidden from everyone and all access stops, but its
  // records and stored files are not removed.
  async deleteProfile(profileId, expectedVersion) {
    if (PROFILE_DELETION_STEP2) {
      const { error } = await getSupabase().functions.invoke('delete-profile', {
        body: { profileId, expectedVersion },
      });
      if (error) throw await toProfileDeletionError(error);
      return;
    }
    unwrap(
      await getSupabase().rpc('request_profile_deletion', {
        p_profile_id: profileId,
        p_expected_version: expectedVersion,
      }),
    );
  },

  // Only with step 2: the creator's profiles hidden by a deletion that stopped halfway
  // (list_my_unfinished_profile_deletions in 20261208000100_profile_deletion_step2.sql).
  async listUnfinishedDeletions() {
    if (!PROFILE_DELETION_STEP2) return [];
    const rows = (unwrap(await getSupabase().rpc('list_my_unfinished_profile_deletions')) ?? []) as {
      profile_id: string;
      name: string;
      expected_version: number;
    }[];
    return rows.map((row) => ({ profileId: row.profile_id, name: row.name, expectedVersion: row.expected_version }));
  },
};
