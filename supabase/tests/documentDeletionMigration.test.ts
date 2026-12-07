import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Static security checks of the PROPOSED migration 20261206000100_medical_documents_deletion.sql
// and of how it fits the applied migrations and the deployed download-document function.
// No database is involved: these check the text the reviewers will apply. Behaviour on a real
// database is covered by run-document-deletion-tests.mjs after deployment.

const root = join(__dirname, '..');
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');
const sql = read('migrations/20261206000100_medical_documents_deletion.sql');
const original = read('migrations/20261202120500_medical_documents_and_storage.sql');
const download = read('functions/download-document/index.ts');
const deleteFn = read('functions/delete-document/index.ts');
const sharing = read('migrations/20261202000000_profiles_and_sharing.sql');
const membership = read('migrations/20261202000100_shared_helpers_and_membership_rpcs.sql');

// executable SQL only (comments removed), lower-case
const code = sql
  .split('\n')
  .map((line) => line.replace(/--.*$/, ''))
  .join('\n')
  .toLowerCase();

function functionBody(name: string): string {
  const start = code.indexOf(`function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = code.indexOf('$$;', code.indexOf('$$', start) + 2);
  return code.slice(start, end);
}

const NEW_FUNCTIONS: [name: string, args: string][] = [
  ['begin_document_deletion', 'uuid, uuid, uuid, integer'],
  ['finish_document_deletion', 'uuid'],
  ['list_stalled_document_deletions', 'interval'],
  ['list_orphan_document_objects', 'interval, integer'],
  ['is_orphan_document_object', 'text'],
  ['claim_orphan_document_object', 'text'],
];

describe('function hardening (contract H1-H3)', () => {
  it.each(NEW_FUNCTIONS)('%s is security definer with an empty search_path', (name) => {
    const body = functionBody(name);
    expect(body).toContain('security definer');
    expect(body).toContain("set search_path = ''");
  });

  it.each(NEW_FUNCTIONS)('%s is revoked from public, anon, authenticated and granted to service_role only', (name, args) => {
    expect(code).toContain(`revoke all on function public.${name}(${args})`);
    expect(code).toMatch(new RegExp(`revoke all on function public\\.${name}\\(${args.replace(/[(),]/g, '\\$&')}\\)\\s+from public, anon, authenticated`));
    expect(code).toContain(`grant execute on function public.${name}(${args})`);
    expect(code).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\)\\s+to service_role;`));
  });

  it('grants nothing to clients: no execute, no table UPDATE/DELETE, no new storage policy', () => {
    expect(code).not.toMatch(/grant [^;]* to (authenticated|anon|public)/);
    expect(code).not.toMatch(/grant\s+(update|delete|all)/);
    expect(code).not.toContain('create policy');
    expect(code).not.toMatch(/delete\s+from\s+storage\./); // files are removed through the Storage API only
  });

  it('has post-checks that fail the migration if clients could update/delete or call the functions', () => {
    expect(code).toContain("has_table_privilege('authenticated', 'public.medical_documents', 'delete')");
    expect(code).toContain("has_table_privilege('authenticated', 'public.medical_documents', 'update')");
    expect(code).toContain("has_function_privilege('authenticated', v_fn, 'execute')");
  });
});

describe('begin_document_deletion', () => {
  const body = functionBody('begin_document_deletion');

  it('checks arguments before reading any record', () => {
    expect(body.indexOf('require_version')).toBeLessThan(body.indexOf('from public.medical_documents'));
    expect(body.indexOf("raise exception 'not_allowed'")).toBeLessThan(body.indexOf('from public.medical_documents'));
  });

  it('locks the profile first, then the document (shared lock order)', () => {
    const profileLock = body.search(/from public\.family_profiles p\s+where p\.id = v_profile_id\s+for update/);
    const documentLock = body.search(/from public\.medical_documents d\s+where d\.id = p_document_id\s+for update/);
    expect(profileLock).toBeGreaterThan(-1);
    expect(documentLock).toBeGreaterThan(profileLock);
  });

  it('access = creator or accepted member of a profile that is not pending deletion; invitations never count', () => {
    expect(body).toContain('v_profile.deletion_pending');
    expect(body).toContain('v_profile.creator_id = p_actor_id');
    expect(body).toMatch(/from public\.profile_members m\s+where m\.profile_id = v_profile_id and m\.user_id = p_actor_id/);
    expect(body).not.toContain('profile_invitations');
  });

  it.each([
    ['pending invitees', /if p_accept then\s+insert into public\.profile_members/],
    ['revoked members', /delete from public\.profile_members\s+where profile_id = p_profile_id and user_id = p_user_id/],
    ['members who left', /delete from public\.profile_members\s+where profile_id = p_profile_id and user_id = auth\.uid\(\)/],
  ])('rejects %s before entering either the initiation or retry branch', (_group, lifecycleRule) => {
    const membershipSchema = sharing.match(/create table public\.profile_members \([\s\S]*?\n\);/)?.[0];
    expect(membershipSchema).toMatch(/primary key \(profile_id, user_id\)/);
    expect(membershipSchema).not.toMatch(/status/);
    expect(sharing).toContain('public.is_profile_creator(p_profile_id) or public.is_profile_member(p_profile_id)');
    expect(sharing).toContain('m.user_id = (select auth.uid()) and not p.deletion_pending');
    expect(membership).toMatch(lifecycleRule);
    const denial = body.search(/if not \(v_profile.creator_id = p_actor_id or v_is_accepted_member\) then\s+raise exception 'not_found'/);
    expect(denial).toBeGreaterThan(body.indexOf('into v_is_accepted_member'));
    expect(denial).toBeLessThan(body.indexOf('if v_document.deletion_pending then'));
    expect(denial).toBeLessThan(body.indexOf('set deletion_pending = true'));
  });

  it('rejects another profile and a stale version BEFORE marking deletion pending', () => {
    expect(body).toContain('v_profile_id <> p_profile_id');
    const staleCheck = body.indexOf('v_document.version <> p_expected_version');
    const markPending = body.indexOf('set deletion_pending = true');
    expect(staleCheck).toBeGreaterThan(-1);
    expect(markPending).toBeGreaterThan(staleCheck);
  });

  it('retry path: only for an already pending row and the version the deletion started from', () => {
    expect(body).toContain('if v_document.deletion_pending then');
    expect(body).toContain('v_document.version - 1 <> p_expected_version');
  });

  it('retires legacy pending names before either an operator cleanup or a retry can remove them', () => {
    expect(code).toMatch(/insert into public\.medical_document_retired_paths \(path_digest\)\s+select sha256\(convert_to\(d\.storage_path, 'utf8'\)\)\s+from public\.medical_documents d\s+where d\.deletion_pending/);
    expect(body.indexOf('insert into public.medical_document_retired_paths')).toBeLessThan(body.indexOf("'resumed', true"));
  });

  it('returns the storage path from the locked row; the caller never supplies one', () => {
    expect(body).toContain("'storage_path', v_document.storage_path");
    expect(body).not.toMatch(/p_storage_path|p_path/);
  });
});

describe('finish_document_deletion', () => {
  const body = functionBody('finish_document_deletion');

  it('only deletes a pending row whose object is confirmed absent', () => {
    const pendingCheck = body.indexOf('if not v_document.deletion_pending then');
    const objectCheck = body.indexOf("o.bucket_id = 'medical-documents'");
    const deletion = body.indexOf('delete from public.medical_documents');
    expect(pendingCheck).toBeGreaterThan(-1);
    expect(objectCheck).toBeGreaterThan(pendingCheck);
    expect(deletion).toBeGreaterThan(objectCheck);
    expect(body).toContain("raise exception 'storage_object_present'");
    expect(body).toMatch(/delete from public\.medical_documents d\s+where d\.id = p_document_id\s+and d\.deletion_pending/);
  });

  it('is idempotent and keeps the profile-first lock order', () => {
    expect(body).toContain("return 'already_deleted'");
    expect(body.search(/from public\.family_profiles p where p\.id = v_profile_id for update/)).toBeLessThan(
      body.search(/from public\.medical_documents d\s+where d\.id = p_document_id\s+for update/),
    );
  });
});

describe('prescriptions (Mazen) are not created or changed here', () => {
  it('no prescription table, column, trigger or function is defined', () => {
    expect(code).not.toMatch(/create (table|trigger|function|or replace function)[^;(]*prescription/);
    expect(code).not.toMatch(/alter table[^;]*prescription/);
    expect(code).not.toMatch(/(update|delete from|insert into) public\.prescription/);
  });

  it('requires one validated same-profile FK that clears only the attachment when prescriptions exists', () => {
    expect(code).toContain("v_prescriptions regclass := to_regclass('public.prescriptions')");
    expect(code).toContain('if v_prescriptions is not null then');
    expect(code).toContain('count(*) = 1');
    expect(code).toContain('c.conkey = array[v_attachment, v_prescription_profile]');
    expect(code).toContain('c.confkey = array[v_document_id, v_document_profile]');
    expect(code).toContain("c.confdeltype = 'n'");
    expect(code).toContain('c.confdelsetcols is not distinct from array[v_attachment]');
    expect(code).toContain('c.convalidated');
  });
});

describe('orphan cleanup safety', () => {
  const listing = functionBody('list_orphan_document_objects');
  const recheck = functionBody('is_orphan_document_object');

  it.each([
    ['listing', listing],
    ['re-check', recheck],
  ])('%s: bucket only, >= 24 h old, unreferenced (pending rows included), skips profiles pending deletion', (_name, body) => {
    expect(body).toContain("o.bucket_id = 'medical-documents'");
    expect(body).toContain("interval '24 hours'");
    expect(body).toMatch(/not exists \(select 1 from public\.medical_documents d where d\.storage_path = o\.name\)/);
    expect(body).toContain('p.deletion_pending');
    expect(body).not.toContain('delete');
  });

  it('the listing never goes below 24 hours and caps the batch size', () => {
    expect(listing).toContain("greatest(coalesce(p_min_age, interval '7 days'), interval '24 hours')");
    expect(listing).toContain('least(greatest(coalesce(p_limit, 500), 1), 1000)');
  });

  it('closes the insert/cleanup race: new rows may only link uploads younger than 1 hour', () => {
    const trigger = functionBody('tg_medical_documents_before_insert');
    expect(trigger).toContain("v_object_created < clock_timestamp() - interval '1 hour'");
  });

  it('retires object names before removal and serializes retirement with new uploads and links', () => {
    for (const name of ['begin_document_deletion', 'claim_orphan_document_object', 'tg_medical_document_check_storage_path', 'tg_medical_documents_before_insert']) {
      const body = functionBody(name);
      expect(body.indexOf('pg_advisory_xact_lock(hashtextextended')).toBeGreaterThan(-1);
      expect(body.indexOf('pg_advisory_xact_lock')).toBeLessThan(body.indexOf('public.medical_document_retired_paths'));
      expect(body).toContain('sha256(convert_to(');
    }
    expect(functionBody('claim_orphan_document_object')).toContain('if not public.is_orphan_document_object(p_object_name)');
    expect(code).toContain('before insert or update of bucket_id, name on storage.objects');
  });

  it('the replaced insert trigger keeps every check of the applied version', () => {
    const trigger = functionBody('tg_medical_documents_before_insert');
    const originalCode = original.toLowerCase();
    for (const check of [
      'perform public.lock_profile_for_change(new.profile_id)',
      "raise exception 'validation:the file was not uploaded. try again.'",
      "raise exception 'not_allowed'",
      'v_object_mime is distinct from new.mime_type',
      'v_object_size > 10485760',
    ]) {
      expect(originalCode).toContain(check);
      expect(trigger).toContain(check);
    }
    expect(code).toContain('revoke all on function public.tg_medical_documents_before_insert() from public, anon, authenticated');
  });
});

describe('pending documents cannot be downloaded (existing pieces, unchanged)', () => {
  it('the applied RLS read policy hides deletion_pending rows', () => {
    expect(original).toMatch(/create policy "medical_documents: read with access"[\s\S]*?not deletion_pending/);
  });

  it('download-document authorises by reading the row AS THE CALLER (through that policy) before fetching bytes', () => {
    const lookup = download.search(/asCaller\s*\.from\('medical_documents'\)/);
    const fetchBytes = download.indexOf('server.storage.from(BUCKET).download(document.storage_path)');
    expect(lookup).toBeGreaterThan(-1);
    expect(fetchBytes).toBeGreaterThan(lookup);
  });
});

describe('delete-document function wiring', () => {
  it('verifies the session with the Auth server and uses the verified user id as the actor', () => {
    expect(deleteFn).toContain('asCaller.auth.getUser(token)');
    expect(deleteFn).toContain('const actorId = userData?.user?.id');
    expect(deleteFn).toContain('p_actor_id: actor');
  });

  it('removes only the path returned by begin, through the Storage API of the private bucket', () => {
    expect(deleteFn).toContain('server.storage.from(BUCKET).remove([path])');
    expect(deleteFn).not.toMatch(/createSignedUrl|getPublicUrl|\.download\(/);
  });

  it('never logs tokens, ids, paths or file names', () => {
    for (const line of deleteFn.split('\n').filter((l) => l.includes('console.'))) {
      expect(line).not.toMatch(/token|documentId|path\b|storage_path|fileName|actor/i);
    }
  });
});
