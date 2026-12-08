// Medical documents maintenance (operator tool, server side only). PROPOSED, NOT RUN.
//
//   node supabase/maintenance/medical-documents-maintenance.mjs orphans [--min-age-hours 168] [--limit 200]
//   node supabase/maintenance/medical-documents-maintenance.mjs stalled
//     -> DRY RUN (default): writes summary counts and displays a confirmation code
//   ... orphans --apply --approve <token>     removes exactly the reviewed orphan objects
//   ... stalled --apply --approve <token>     finishes exactly the reviewed interrupted deletions
//
// Requires (environment only, never files in the repository):
//   MEDIFAMILY_SUPABASE_URL           https://<ref>.supabase.co
//   MEDIFAMILY_CONFIRM_PROJECT_REF    <ref> typed again, so the wrong project is never touched
//   MEDIFAMILY_SECRET_KEY             the project's secret (service role) key; never printed or saved
//   MEDIFAMILY_REPORT_DIR (optional)  where reports go; default <temp>/medifamily-maintenance, never the repo
//
// Safety:
//   - bucket medical-documents only; object names must match {profile_id}/{upload_id}/{file_name}
//   - orphans: at least 24 h old (database rule: rows can only link uploads younger than 1 h),
//     not referenced by any document row (pending ones included), not in a profile pending deletion
//   - --apply needs the token from a dry run; the list is rebuilt and must produce the SAME token,
//     otherwise nothing is deleted (anything changed since the review needs a new review)
//   - each orphan is re-checked and its name retired before removal
//   - stalled deletions are finished with the same two steps as delete-document (remove object,
//     then finish_document_deletion, which re-checks that the object is gone)
import { createClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { approvalInput, BUCKET, parseArgs, projectRefMatches, safeOrphanCandidates, safeStalledDeletions } from './maintenanceRules.ts';

const options = parseArgs(process.argv.slice(2));
if ('error' in options) {
  console.error(options.error);
  process.exit(2);
}
const url = process.env.MEDIFAMILY_SUPABASE_URL ?? '';
const secret = process.env.MEDIFAMILY_SECRET_KEY ?? '';
if (!projectRefMatches(url, process.env.MEDIFAMILY_CONFIRM_PROJECT_REF) || !secret) {
  console.error('Set MEDIFAMILY_SUPABASE_URL, MEDIFAMILY_CONFIRM_PROJECT_REF (same ref) and MEDIFAMILY_SECRET_KEY.');
  process.exit(2);
}
const server = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
const token = (items) => createHmac('sha256', secret).update(JSON.stringify([
  process.env.MEDIFAMILY_CONFIRM_PROJECT_REF, options.minAgeHours, options.limit,
  approvalInput(options.mode, items.map((item) => JSON.stringify(item))),
])).digest('hex');
const now = new Date();

async function listOrphans() {
  const { data, error } = await server.rpc('list_orphan_document_objects', {
    p_min_age: `${options.minAgeHours} hours`,
    p_limit: options.limit,
  });
  if (error) throw new Error('listing failed');
  return safeOrphanCandidates(data ?? [], now, options.minAgeHours);
}

async function listStalled() {
  const { data, error } = await server.rpc('list_stalled_document_deletions', { p_min_age: '15 minutes' });
  if (error) throw new Error('listing failed');
  return safeStalledDeletions(data ?? [], now);
}

function saveReport(report) {
  // Reports contain only summary counts and anonymous per-candidate results.
  const dir = process.env.MEDIFAMILY_REPORT_DIR || join(tmpdir(), 'medifamily-maintenance');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${options.mode}-${options.apply ? 'apply' : 'dry-run'}-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  return file;
}

async function main() {
  const items = options.mode === 'orphans' ? await listOrphans() : await listStalled();
  const approval = token(items);

  if (!options.apply) {
    const file = saveReport({
      mode: options.mode,
      dryRun: true,
      generatedAt: now.toISOString(),
      count: items.length,
      objectsPresent: items.filter((item) => options.mode === 'orphans' || item.object_present).length,
    });
    console.log(`DRY RUN: ${items.length} ${options.mode} candidate(s); nothing was changed.`);
    console.log(`Report: ${file}`);
    if (items.length) console.log(`After review, apply with: --apply --approve ${approval}`);
    return;
  }

  if (approval !== options.approve) {
    console.error('The candidate list changed since the reviewed dry run (token mismatch). Nothing was changed. Run a new dry run.');
    process.exit(3);
  }

  const done = [];
  for (const [index, item] of items.entries()) {
    const candidate = index + 1;
    if (options.mode === 'orphans') {
      const check = await server.rpc('claim_orphan_document_object', { p_object_name: item.object_name });
      if (check.error || check.data !== true) {
        done.push({ candidate, result: check.error ? 'failed (claim)' : 'skipped (no longer an orphan)' });
        continue;
      }
      const removed = await server.storage.from(BUCKET).remove([item.object_name]);
      done.push({ candidate, result: removed.error ? 'failed (file)' : 'removed' });
    } else {
      const removed = await server.storage.from(BUCKET).remove([item.storage_path]);
      if (removed.error) {
        done.push({ candidate, result: 'failed (file)' });
        continue;
      }
      const finished = await server.rpc('finish_document_deletion', { p_document_id: item.document_id });
      const result = finished.data === 'deleted' || finished.data === 'already_deleted' ? finished.data : null;
      done.push({ candidate, result: finished.error || !result ? 'failed (finish)' : result });
    }
  }
  const file = saveReport({ mode: options.mode, dryRun: false, generatedAt: now.toISOString(), done });
  console.log(`APPLIED: ${done.filter((d) => d.result === 'removed' || d.result === 'deleted' || d.result === 'already_deleted').length}/${items.length}. Report: ${file}`);
  if (done.some((item) => item.result.startsWith('failed'))) process.exitCode = 1;
}

main().catch(() => {
  console.error('Maintenance did not finish. Run a fresh dry run to check remaining candidates.');
  process.exit(1);
});
