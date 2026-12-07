import { describe, expect, it } from '@jest/globals';

import {
  approvalInput,
  MIN_ORPHAN_AGE_HOURS,
  parseArgs,
  projectRefMatches,
  safeOrphanCandidates,
  safeStalledDeletions,
  type OrphanCandidate,
} from './maintenanceRules';

const NOW = new Date('2026-12-06T12:00:00Z');
const P = '11111111-1111-4111-8111-111111111111';
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const orphan = (name: string, ageHours: number): OrphanCandidate => ({ object_name: name, created_at: hoursAgo(ageHours), size_bytes: 10 });

describe('orphan cleanup arguments', () => {
  it('is a dry run unless --apply is given, and --apply needs a reviewed approval token', () => {
    expect(parseArgs(['orphans'])).toMatchObject({ mode: 'orphans', apply: false });
    expect(parseArgs(['orphans', '--apply'])).toEqual({ error: expect.stringContaining('--approve') });
    expect(parseArgs(['orphans', '--apply', '--approve', 'abc'])).toEqual({ error: expect.any(String) });
    expect(parseArgs(['orphans', '--apply', '--approve', 'a'.repeat(64)])).toMatchObject({ apply: true });
  });

  it('never accepts a minimum age below 24 hours', () => {
    expect(parseArgs(['orphans', '--min-age-hours', '1'])).toMatchObject({ minAgeHours: MIN_ORPHAN_AGE_HOURS });
    expect(parseArgs(['orphans', '--min-age-hours', 'soon'])).toMatchObject({ minAgeHours: MIN_ORPHAN_AGE_HOURS });
    expect(parseArgs(['orphans', '--min-age-hours', '200'])).toMatchObject({ minAgeHours: 200 });
  });

  it('rejects unknown modes and options', () => {
    expect(parseArgs([])).toHaveProperty('error');
    expect(parseArgs(['everything'])).toHaveProperty('error');
    expect(parseArgs(['orphans', '--bucket', 'other'])).toHaveProperty('error');
    expect(parseArgs(['orphans', '--limit', '5000'])).toHaveProperty('error');
  });

  it('only runs against the project ref typed again by the operator', () => {
    expect(projectRefMatches('https://abcdefghijklmnopqrst.supabase.co', 'abcdefghijklmnopqrst')).toBe(true);
    expect(projectRefMatches('https://abcdefghijklmnopqrst.supabase.co', 'zzzzzzzzzzzzzzzzzzzz')).toBe(false);
    expect(projectRefMatches('https://abcdefghijklmnopqrst.supabase.co', undefined)).toBe(false);
    expect(projectRefMatches('http://localhost:54321', 'localhost')).toBe(false);
  });
});

describe('orphan candidates (defence in depth on top of the SQL listing)', () => {
  it('keeps only bucket-layout objects older than the minimum age, sorted and without duplicates', () => {
    const rows = [
      orphan(`${P}/upload-old-002/b.png`, 30),
      orphan(`${P}/upload-new-001/in-progress.pdf`, 2), // an upload in progress
      orphan(`${P}/upload-old-001/a.pdf`, 48),
      orphan(`${P}/upload-old-001/a.pdf`, 48),
      orphan('../etc/passwd', 100),
      orphan(`${P}/x/too-short-upload-id.png`, 100),
      orphan(`${P}/upload-old-003/..`, 100),
      orphan(`not-a-uuid/upload-old-004/c.png`, 100),
    ];
    expect(safeOrphanCandidates(rows, NOW, 24).map((r) => r.object_name)).toEqual([`${P}/upload-old-001/a.pdf`, `${P}/upload-old-002/b.png`]);
  });

  it('a candidate exactly at the minimum age is still protected', () => {
    expect(safeOrphanCandidates([orphan(`${P}/upload-old-001/a.pdf`, 24)], NOW, 24)).toEqual([]);
  });
});

describe('interrupted deletions', () => {
  it('only lists pending documents older than 15 minutes whose path is inside their own profile', () => {
    const rows = [
      { document_id: 'd2', profile_id: P, storage_path: `${P}/upload-0001/a.pdf`, pending_since: hoursAgo(1), object_present: true },
      { document_id: 'd1', profile_id: P, storage_path: `${P}/upload-0002/b.pdf`, pending_since: hoursAgo(0.1), object_present: false },
      { document_id: 'd3', profile_id: P, storage_path: `22222222-2222-4222-8222-222222222222/upload-0003/c.pdf`, pending_since: hoursAgo(2), object_present: true },
    ];
    expect(safeStalledDeletions(rows, NOW).map((r) => r.document_id)).toEqual(['d2']);
  });
});

describe('approval token input', () => {
  it('depends on the mode and the exact set of items, not their order', () => {
    expect(approvalInput('orphans', ['b', 'a'])).toBe(approvalInput('orphans', ['a', 'b']));
    expect(approvalInput('orphans', ['a'])).not.toBe(approvalInput('stalled', ['a']));
    expect(approvalInput('orphans', ['a'])).not.toBe(approvalInput('orphans', ['a', 'c']));
  });
});
