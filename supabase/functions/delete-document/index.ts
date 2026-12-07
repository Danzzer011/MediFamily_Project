// Supabase Edge Function: delete-document   (Task 13, PROPOSED, NOT DEPLOYED)
//
// POST /functions/v1/delete-document
//   body:    {"documentId": "<uuid>", "profileId": "<uuid>", "expectedVersion": <integer>}
//   headers: Authorization: Bearer <user access token>, apikey: <publishable key>
//
// Permanently deletes ONE medical document (its file and its row), only for a user who can access
// its profile right now and who sends the version they saw. See deletionFlow.ts for the steps and
// supabase/migrations/20261206000100_medical_documents_deletion.sql for the database side.
//
//   200 {"deleted": true}                              row and file are gone
//   400 validation | 401 auth | 403 not_allowed | 404 not_found (missing, no access, other profile,
//   pending invitee, revoked member) | 409 stale_record | 503 deletion_incomplete (the document is
//   hidden and pending; send the same request again to finish) | 500 unknown
//
// The client never sends a storage path: it is read from the authorised row by the database.
// Server credentials (secret key) stay inside this function; tokens, keys, paths and file names
// are never logged or echoed.
//
// Environment: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEYS, SUPABASE_SECRET_KEYS (legacy
// SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY as fallback), optional MEDIFAMILY_STORAGE_SECRET_KEY.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

import {
  BUCKET,
  corsHeaders,
  type DeleteErrorCode,
  MAX_BODY_BYTES,
  noStoreHeaders,
  parseDeleteRequest,
  RpcError,
  runDocumentDeletion,
  statusFor,
} from './deletionFlow.ts';

function keyFromDictionary(variable: string): string {
  try {
    const dictionary = JSON.parse(Deno.env.get(variable) ?? '{}') as Record<string, unknown>;
    const value = dictionary.default ?? Object.values(dictionary)[0];
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const publicKey = keyFromDictionary('SUPABASE_PUBLISHABLE_KEYS') || (Deno.env.get('SUPABASE_ANON_KEY') ?? '');
const serverKey =
  Deno.env.get('MEDIFAMILY_STORAGE_SECRET_KEY') ||
  keyFromDictionary('SUPABASE_SECRET_KEYS') ||
  (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(), ...noStoreHeaders(), 'Content-Type': 'application/json; charset=utf-8' },
  });
}
const errorResponse = (code: DeleteErrorCode) => json(statusFor(code), { error: code });

async function readRequestBody(request: Request): Promise<string> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) throw new Error('request too large');
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...corsHeaders(), ...noStoreHeaders() } });
  }
  if (request.method !== 'POST') return errorResponse('method_not_allowed');
  if (!supabaseUrl || !publicKey || !serverKey) {
    console.error('delete-document: missing function configuration');
    return errorResponse('unknown');
  }

  // 1. authentication: the Auth server must still accept the token (signed-out sessions refused)
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '');
  if (!match) return errorResponse('auth');
  const token = match[1];

  const asCaller = createClient(supabaseUrl, publicKey, {
    ...clientOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: userData, error: userError } = await asCaller.auth.getUser(token);
  if (userError) {
    const status = (userError as { status?: number }).status ?? 0;
    const unreachable = userError.name === 'AuthRetryableFetchError' || status >= 500;
    if (unreachable) console.error('delete-document: Auth server unavailable');
    return errorResponse(unreachable ? 'unknown' : 'auth');
  }
  const actorId = userData?.user?.id;
  if (!actorId) return errorResponse('auth');

  let deleteRequest;
  try {
    deleteRequest = parseDeleteRequest(await readRequestBody(request));
  } catch {
    return errorResponse('validation');
  }
  if (!deleteRequest) return errorResponse('validation');

  // 2-4. begin (authorise + pending) -> remove object -> finish, all with server credentials
  const server = createClient(supabaseUrl, serverKey, clientOptions);
  const outcome = await runDocumentDeletion(
    {
      async begin(actor, req) {
        const { data, error } = await server.rpc('begin_document_deletion', {
          p_actor_id: actor,
          p_document_id: req.documentId,
          p_profile_id: req.profileId,
          p_expected_version: req.expectedVersion,
        });
        if (error) throw new RpcError(error.message);
        const row = (data ?? {}) as { storage_path?: unknown; resumed?: unknown };
        return { storagePath: row.storage_path, resumed: row.resumed === true };
      },
      async removeObject(path) {
        // remove() succeeds with an empty list when the object is already gone
        const { error } = await server.storage.from(BUCKET).remove([path]);
        if (error) throw new Error('storage remove failed');
      },
      async finish(documentId) {
        const { data, error } = await server.rpc('finish_document_deletion', { p_document_id: documentId });
        if (error || (data !== 'deleted' && data !== 'already_deleted')) throw new Error('document finalization failed');
        return data;
      },
    },
    actorId,
    deleteRequest,
  );

  if (outcome.ok) return json(200, { deleted: true });
  if (outcome.code === 'deletion_incomplete' || outcome.code === 'unknown') {
    console.error(`delete-document: stopped at ${outcome.step}`); // step name only, no ids or paths
  }
  return errorResponse(outcome.code);
});
