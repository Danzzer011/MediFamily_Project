// Rules for the medical documents maintenance script (orphan cleanup and interrupted deletions).
// Pure functions, no I/O: unit tested in maintenanceRules.test.ts and used by
// medical-documents-maintenance.mjs. Server-side operator tool only; never part of the app.

export const BUCKET = 'medical-documents';
/** Objects younger than this are never cleanup candidates (uploads in progress, and the database
 * refuses to link uploads older than 1 hour, so a 24 h old object can never become referenced). */
export const MIN_ORPHAN_AGE_HOURS = 24;
export const DEFAULT_ORPHAN_AGE_HOURS = 24 * 7;
export const MIN_STALLED_AGE_MINUTES = 15;

const OBJECT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_-]{8,64}\/[^/]{1,255}$/;

export type Mode = 'orphans' | 'stalled';
export type Options = {
  mode: Mode;
  /** false = dry run (the default): list only, change nothing */
  apply: boolean;
  approve: string | null;
  minAgeHours: number;
  limit: number;
};

export function parseArgs(argv: string[]): Options | { error: string } {
  const [mode, ...rest] = argv;
  if (mode !== 'orphans' && mode !== 'stalled') return { error: 'First argument must be "orphans" or "stalled".' };
  const options: Options = { mode, apply: false, approve: null, minAgeHours: DEFAULT_ORPHAN_AGE_HOURS, limit: 200 };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--approve') options.approve = rest[++i] ?? '';
    else if (arg === '--min-age-hours') options.minAgeHours = Number(rest[++i]);
    else if (arg === '--limit') options.limit = Number(rest[++i]);
    else return { error: `Unknown option ${arg}` };
  }
  if (!Number.isFinite(options.minAgeHours) || options.minAgeHours < MIN_ORPHAN_AGE_HOURS) {
    options.minAgeHours = MIN_ORPHAN_AGE_HOURS; // never below 24 hours
  }
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 1000) return { error: '--limit must be 1-1000.' };
  if (options.apply && !/^[0-9a-f]{64}$/.test(options.approve ?? '')) {
    return { error: '--apply needs --approve <token> from a dry run report.' };
  }
  return options;
}

/** The project ref the operator typed must match the URL, so the wrong project is never cleaned. */
export function projectRefMatches(url: string, confirmedRef: string | undefined): boolean {
  const match = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url ?? '');
  return !!match && !!confirmedRef && match[1] === confirmedRef;
}

export type OrphanCandidate = { object_name: string; created_at: string; size_bytes: number | null };

/** Defence in depth on top of the SQL listing: right bucket layout, old enough, no duplicates. */
export function safeOrphanCandidates(rows: OrphanCandidate[], now: Date, minAgeHours: number): OrphanCandidate[] {
  const cutoff = now.getTime() - Math.max(minAgeHours, MIN_ORPHAN_AGE_HOURS) * 3600_000;
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      if (typeof row.object_name !== 'string' || !OBJECT_NAME.test(row.object_name)) return false;
      if (['.', '..'].includes(row.object_name.split('/')[2])) return false;
      const created = Date.parse(row.created_at);
      if (!Number.isFinite(created) || created >= cutoff) return false;
      if (seen.has(row.object_name)) return false;
      seen.add(row.object_name);
      return true;
    })
    .sort((a, b) => a.object_name.localeCompare(b.object_name));
}

export type StalledDeletion = { document_id: string; profile_id: string; storage_path: string; pending_since: string; object_present: boolean };

export function safeStalledDeletions(rows: StalledDeletion[], now: Date): StalledDeletion[] {
  const cutoff = now.getTime() - MIN_STALLED_AGE_MINUTES * 60_000;
  return rows
    .filter(
      (row) =>
        typeof row.storage_path === 'string' &&
        OBJECT_NAME.test(row.storage_path) &&
        row.storage_path.startsWith(`${row.profile_id}/`) &&
        !['.', '..'].includes(row.storage_path.split('/')[2]) &&
        Date.parse(row.pending_since) < cutoff,
    )
    .sort((a, b) => a.document_id.localeCompare(b.document_id));
}

/** Canonical text that the approval token (SHA-256) is computed from: mode + exact item list. */
export function approvalInput(mode: Mode, items: string[]): string {
  return `${mode}\n${[...items].sort().join('\n')}`;
}
