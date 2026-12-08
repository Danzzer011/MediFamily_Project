import type {
  FamilyProfile,
  HealthInformation,
  ProfileBasicInput,
  ProfileSummary,
  UnfinishedProfileDeletion,
} from '../models/FamilyProfile';
import { DATA_SOURCE, isProfileDeletionPermanent, PROFILE_DELETION_STEP2 } from '../config/dataSource';
import { demoProfileRepository } from './demo/demoProfileRepository';
import { supabaseProfileRepository } from './supabase/supabaseProfileRepository';

/**
 * Family profiles (FR01) and their health information (FR02).
 * Every operation acts as the signed-in account. Updates and deletions take
 * the version that was loaded and throw `AppError('stale_record')` if the
 * profile has changed since.
 */
export type ProfileRepository = {
  /** Profiles the account created or accepted an invitation to. */
  listAccessibleProfiles(): Promise<ProfileSummary[]>;
  getProfile(profileId: string): Promise<FamilyProfile>;
  createProfile(input: ProfileBasicInput): Promise<FamilyProfile>;
  updateBasicInfo(
    profileId: string,
    expectedVersion: number,
    input: ProfileBasicInput,
  ): Promise<FamilyProfile>;
  updateHealthInformation(
    profileId: string,
    expectedVersion: number,
    info: HealthInformation,
  ): Promise<FamilyProfile>;
  /** Creator only. Removes the profile with all its records, members and invitations. */
  deleteProfile(profileId: string, expectedVersion: number): Promise<void>;
  /** Creator only. Deletions this account started but did not finish (empty when step 2 is off). */
  listUnfinishedDeletions(): Promise<UnfinishedProfileDeletion[]>;
};

// Demo data by default; Supabase when EXPO_PUBLIC_DATA_SOURCE=supabase (see src/config/dataSource.ts).
export const profileRepository: ProfileRepository = DATA_SOURCE === 'supabase' ? supabaseProfileRepository : demoProfileRepository;

// False while Supabase deletion is only step 1 (EXPO_PUBLIC_PROFILE_DELETION not 'enabled');
// screens must not call it permanent then.
export const profileDeletionIsPermanent = isProfileDeletionPermanent(DATA_SOURCE, PROFILE_DELETION_STEP2);
