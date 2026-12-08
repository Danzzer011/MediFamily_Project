// Which backend the repositories use.
//   demo     - Phase 1 in-memory demonstration data (the default, no setup needed)
//   supabase - real accounts and saved data; needs EXPO_PUBLIC_SUPABASE_URL and
//              EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local (see README)
// Modules switch over one at a time, so in supabase mode a screen that has not been
// moved yet still uses its demo repository.
export type DataSource = 'demo' | 'supabase';

export const DATA_SOURCE: DataSource = process.env.EXPO_PUBLIC_DATA_SOURCE === 'supabase' ? 'supabase' : 'demo';

// Profile deletion step 2 (the delete-profile Edge Function removes the files, then the profile).
// Off until that function and its migration are deployed: then Supabase deletion is step 1 only.
export const PROFILE_DELETION_STEP2 = process.env.EXPO_PUBLIC_PROFILE_DELETION === 'enabled';

// Supabase profile deletion without step 2 only hides the profile from everyone: its records and
// files are not removed, so it must not be presented as a permanent deletion.
export function isProfileDeletionPermanent(source: DataSource, step2Enabled = false): boolean {
  return source !== 'supabase' || step2Enabled;
}
