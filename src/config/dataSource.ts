// Which backend the repositories use.
//   demo     - Phase 1 in-memory demonstration data (the default, no setup needed)
//   supabase - real accounts and saved data; needs EXPO_PUBLIC_SUPABASE_URL and
//              EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local (see README)
// Modules switch over one at a time, so in supabase mode a screen that has not been
// moved yet still uses its demo repository.
export type DataSource = 'demo' | 'supabase';

export const DATA_SOURCE: DataSource = process.env.EXPO_PUBLIC_DATA_SOURCE === 'supabase' ? 'supabase' : 'demo';

// Supabase profile deletion is only step 1 for now: the profile is hidden from everyone, but its
// records and files are not removed yet (Storage cleanup comes with the documents module).
// So it must not be presented as a permanent deletion.
export function isProfileDeletionPermanent(source: DataSource): boolean {
  return source !== 'supabase';
}
