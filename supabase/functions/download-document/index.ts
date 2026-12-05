// Supabase Edge Function: download-document
//
// POST /functions/v1/download-document   body: {"documentId": "<uuid>"}
// Headers: Authorization: Bearer <user access token>, apikey: <publishable key>
//
// Returns the file bytes of ONE medical document, only if the caller can access it right now:
//   1. the access token is verified with the Auth server (getUser): an expired, invalid or
//      signed-out session is refused (401)
//   2. the document row is read with a client acting AS THE CALLER, so the existing RLS policy
//      "medical_documents: read with access" decides (has_profile_access + not deletion_pending):
//      revoked members, pending invitees, outsiders, pending-deletion profiles and pending-deletion
//      documents all get the same 404, without revealing whether the document exists
//   3. only then is the file fetched from the private bucket with server-side credentials, using
//      the storage_path from that authorised row (the client never sends a path)
// The bytes are returned directly with Cache-Control: private, no-store. There is no redirect and
// no public or signed URL. Tokens and keys are never logged or echoed.
//
// Environment (reserved Edge Function secrets): SUPABASE_URL, SUPABASE_PUBLISHABLE_KEYS and
// SUPABASE_SECRET_KEYS (legacy SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY as fallback). An optional
// function secret MEDIFAMILY_STORAGE_SECRET_KEY overrides the server key. The secret key
// stays on the server.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

import {
  contentDisposition,
  corsHeaders,
  type DownloadErrorCode,
  isDocumentId,
  noStoreHeaders,
  safeContentType,
  safeFileName,
  statusFor,
} from './documentResponse.ts';

const BUCKET = 'medical-documents';
const MAX_BODY_BYTES = 1024;
const MAX_FILE_BYTES = 10485760;

// The project's own keys from the reserved Edge Function secrets. SUPABASE_PUBLISHABLE_KEYS and
// SUPABASE_SECRET_KEYS are JSON dictionaries (name -> key); "default" is preferred, otherwise the
// first entry. The deprecated legacy variables are only a fallback. Values are never logged.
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

function errorResponse(code: DownloadErrorCode): Response {
  return new Response(JSON.stringify({ error: code }), {
    status: statusFor(code),
    headers: { ...corsHeaders(), ...noStoreHeaders(), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function readDocumentId(request: Request): Promise<string | null> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const body = JSON.parse(text) as { documentId?: unknown };
    return isDocumentId(body?.documentId) ? body.documentId.toLowerCase() : null;
  } catch {
    return null;
  }
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...corsHeaders(), ...noStoreHeaders() } });
  }
  if (request.method !== 'POST') return errorResponse('method_not_allowed');
  if (!supabaseUrl || !publicKey || !serverKey) {
    console.error('download-document: missing function configuration');
    return errorResponse('unknown');
  }

  // 1. authentication: a bearer token that the Auth server still accepts
  const authorization = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);
  if (!match) return errorResponse('auth');
  const token = match[1];

  const documentId = await readDocumentId(request);
  if (!documentId) return errorResponse('validation');

  const asCaller = createClient(supabaseUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // getUser asks the Auth server, which also checks the token's session_id: a token whose session was
  // signed out (scope global or local) is refused with session_not_found even before it expires
  // (verified on medifamily-test, 3 Dec). PostgREST alone would still accept such a token, so this
  // call must come before the RLS read.
  const { data: userData, error: userError } = await asCaller.auth.getUser(token);
  if (userError) {
    const status = (userError as { status?: number }).status ?? 0;
    const unreachable = userError.name === 'AuthRetryableFetchError' || status >= 500;
    if (unreachable) console.error('download-document: Auth server unavailable');
    return errorResponse(unreachable ? 'unknown' : 'auth');
  }
  if (!userData?.user) return errorResponse('auth');

  // 2. authorisation through the caller's own RLS (current membership, not pending)
  const { data: document, error: documentError } = await asCaller
    .from('medical_documents')
    .select('id, storage_path, mime_type, original_file_name')
    .eq('id', documentId)
    .maybeSingle();
  if (documentError) {
    console.error('download-document: document lookup failed', documentError.code ?? '');
    return errorResponse('unknown');
  }
  if (!document) return errorResponse('not_found');

  // 3. fetch the bytes with server credentials, from the path in the authorised row only
  const server = createClient(supabaseUrl, serverKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: file, error: fileError } = await server.storage.from(BUCKET).download(document.storage_path);
  if (fileError || !file) {
    // the row exists but the object is gone (e.g. a deletion in progress): same answer as missing
    console.error('download-document: storage download failed');
    return errorResponse('not_found');
  }
  if (file.size > MAX_FILE_BYTES) {
    console.error('download-document: object larger than the bucket limit');
    return errorResponse('unknown');
  }

  const contentType = safeContentType(document.mime_type);
  const fileName = safeFileName(document.original_file_name, contentType);
  const bytes = new Uint8Array(await file.arrayBuffer());

  return new Response(bytes, {
    status: 200,
    headers: {
      ...corsHeaders(),
      ...noStoreHeaders(),
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': contentDisposition(fileName),
    },
  });
});
