import * as Crypto from 'expo-crypto';

import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import {
  buildStoragePath,
  DOCUMENT_CATEGORIES,
  type DocumentCategory,
  FILE_TOO_LARGE_MESSAGE,
  type MedicalDocument,
  normalisePickedFile,
  originalFileNameFor,
  UNSUPPORTED_FILE_MESSAGE,
  validateFileSize,
  validatePickedFile,
} from '../../models/MedicalDocument';
import type { DocumentFile, DocumentRepository } from '../documentRepository';
import { toSupabaseAppError, unwrap } from './supabaseErrors';

// The private bucket (supabase/migrations/20261202120500). Files are only uploaded from the app;
// they are read back only through the download-document Edge Function.
const BUCKET = 'medical-documents';
const DOWNLOAD_FUNCTION = 'download-document';

// One row of the medical_documents table (deletion_pending rows are hidden by RLS).
export type DocumentRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  profile_id: string;
  title: string;
  category: string;
  relevant_date: string;
  storage_path: string;
  original_file_name: string;
  mime_type: string;
};

const DOCUMENT_COLUMNS =
  'id, version, created_at, updated_at, profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type';

// snake_case database row -> the app's MedicalDocument model
export function toMedicalDocument(row: DocumentRow): MedicalDocument {
  const category = DOCUMENT_CATEGORIES.includes(row.category as DocumentCategory) ? (row.category as DocumentCategory) : 'other';
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    profileId: row.profile_id,
    title: row.title,
    category,
    relevantDate: row.relevant_date,
    storagePath: row.storage_path,
    originalFileName: row.original_file_name,
    mimeType: row.mime_type,
  };
}

export const SAVE_AFTER_UPLOAD_FAILED_MESSAGE =
  'Your file was uploaded, but the document could not be saved. Please try again.';
export const DELETE_NOT_AVAILABLE_MESSAGE =
  'Deleting documents is not available yet while your data is stored online. The document was not deleted.';
export const FILE_READ_FAILED_MESSAGE = 'That file could not be read. Try another one.';
export const DUPLICATE_UPLOAD_MESSAGE = 'This file is already being saved. Please wait.';

// Uploads that are still running, so a double tap cannot store the same file twice.
const uploadsInProgress = new Set<string>();

// The picked file's real bytes. Works for the file, content, blob and data addresses that
// Expo's camera and document pickers return.
async function readFileBytes(uri: string): Promise<ArrayBuffer> {
  try {
    const response = await fetch(uri);
    if (!response.ok && response.status !== 0) throw new Error('read failed');
    return await response.arrayBuffer();
  } catch {
    throw new AppError('validation', FILE_READ_FAILED_MESSAGE);
  }
}

type StorageLikeError = { message?: string; status?: number; statusCode?: string | number };

// Storage refusals the user can fix are shown as validation messages; the rest use the shared mapping.
function toUploadError(error: unknown): AppError {
  const e = (error ?? {}) as StorageLikeError;
  const status = Number(e.statusCode ?? e.status ?? 0);
  const message = (e.message ?? '').toLowerCase();
  if (status === 413 || message.includes('exceeded the maximum allowed size') || message.includes('too large')) {
    return new AppError('validation', FILE_TOO_LARGE_MESSAGE);
  }
  if (status === 415 || message.includes('mime type') || message.includes('invalid_mime_type')) {
    return new AppError('validation', UNSUPPORTED_FILE_MESSAGE);
  }
  return toSupabaseAppError(error);
}

async function getDocument(profileId: string, documentId: string): Promise<MedicalDocument | null> {
  const row = unwrap(
    await getSupabase()
      .from('medical_documents')
      .select(DOCUMENT_COLUMNS)
      .eq('profile_id', profileId)
      .eq('id', documentId)
      .maybeSingle(),
  ) as DocumentRow | null;
  return row ? toMedicalDocument(row) : null;
}

// What the download function answers with an error status.
function downloadError(status: number): AppError {
  if (status === 400) return new AppError('validation', 'This document link is not valid.');
  if (status === 401) return new AppError('auth', 'Your session has ended. Please log in again.');
  if (status === 404) return new AppError('not_found', 'This document no longer exists or you no longer have access to it.');
  return new AppError('unknown', 'The document could not be downloaded. Please try again.');
}

export const supabaseDocumentRepository: DocumentRepository = {
  async list(profileId) {
    await requireUserId();
    const rows = unwrap(
      await getSupabase()
        .from('medical_documents')
        .select(DOCUMENT_COLUMNS)
        .eq('profile_id', profileId)
        .order('relevant_date', { ascending: false })
        .order('created_at', { ascending: false }),
    ) as DocumentRow[] | null;
    return (rows ?? []).map(toMedicalDocument);
  },

  async get(profileId, documentId) {
    await requireUserId();
    return getDocument(profileId, documentId);
  },

  async create(profileId, details, file) {
    await requireUserId();
    const fileProblem = validatePickedFile(file);
    if (fileProblem) throw new AppError('validation', fileProblem);
    const checked = normalisePickedFile(file);

    const key = `${profileId}|${checked.uri}`;
    if (uploadsInProgress.has(key)) throw new AppError('validation', DUPLICATE_UPLOAD_MESSAGE);
    uploadsInProgress.add(key);
    try {
      // the real size of the bytes, not what the picker reported
      const bytes = await readFileBytes(checked.uri);
      const sizeProblem = validateFileSize(bytes.byteLength);
      if (sizeProblem) throw new AppError('validation', sizeProblem);

      const uploadId = Crypto.randomUUID();
      let storagePath: string;
      try {
        storagePath = buildStoragePath(profileId, uploadId, checked.fileName, checked.mimeType);
      } catch {
        // not a real profile id: nothing to upload to
        throw new AppError('not_found');
      }

      const upload = await getSupabase()
        .storage.from(BUCKET)
        .upload(storagePath, bytes, { contentType: checked.mimeType, upsert: false });
      if (upload.error) throw toUploadError(upload.error);

      // only after the file is stored: the document row (the database checks the object again)
      const inserted = await getSupabase()
        .from('medical_documents')
        .insert({
          profile_id: profileId,
          title: details.title.trim(),
          category: details.category,
          relevant_date: details.relevantDate,
          storage_path: storagePath,
          original_file_name: originalFileNameFor(checked.fileName),
          mime_type: checked.mimeType,
        })
        .select(DOCUMENT_COLUMNS)
        .single();
      if (inserted.error) {
        // The file stays in private storage and is not reachable without a row. It is not
        // removed here: the app has no delete permission on storage, and cleanup is a later
        // server-side task.
        // 'validation' would make the form drop the picked file, so it is reported as 'unknown'
        const mapped = toSupabaseAppError(inserted.error);
        throw new AppError(mapped.code === 'validation' ? 'unknown' : mapped.code, SAVE_AFTER_UPLOAD_FAILED_MESSAGE);
      }
      return toMedicalDocument(inserted.data as DocumentRow);
    } finally {
      uploadsInProgress.delete(key);
    }
  },

  async updateDetails(profileId, id, expectedVersion, details) {
    await requireUserId();
    // the function finds the document by id only, so first make sure it belongs to this profile
    const current = await getDocument(profileId, id);
    if (!current) throw new AppError('not_found');
    const row = unwrap(
      await getSupabase().rpc('update_document_details', {
        p_document_id: id,
        p_expected_version: expectedVersion,
        p_title: details.title,
        p_category: details.category,
        p_relevant_date: details.relevantDate,
      }),
    ) as DocumentRow;
    return toMedicalDocument(row);
  },

  async remove() {
    // Permanent deletion (row, file and prescription links) is a later server-side workflow.
    // Never report success for something that did not happen.
    throw new AppError('not_allowed', DELETE_NOT_AVAILABLE_MESSAGE);
  },

  async downloadFile(profileId, documentId): Promise<DocumentFile> {
    await requireUserId();
    const document = await getDocument(profileId, documentId);
    if (!document) throw new AppError('not_found', 'This document no longer exists or you no longer have access to it.');

    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new AppError('auth', 'Your session has ended. Please log in again.');

    // fetch, not functions.invoke: invoke reads image responses as text, which would corrupt the bytes
    let response: Response;
    try {
      response = await fetch(`${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/${DOWNLOAD_FUNCTION}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ documentId: document.id }),
      });
    } catch {
      throw new AppError('offline', 'An internet connection is required to open this document.');
    }
    if (response.status !== 200) throw downloadError(response.status);

    let bytes: ArrayBuffer;
    try {
      bytes = await response.arrayBuffer();
    } catch {
      throw new AppError('offline', 'The download was interrupted. Please try again.');
    }
    const expectedLength = response.headers.get('Content-Length');
    if (expectedLength !== null && Number(expectedLength) !== bytes.byteLength) {
      throw new AppError('unknown', 'The document could not be downloaded completely. Please try again.');
    }
    if (bytes.byteLength === 0) {
      throw new AppError('unknown', 'The document could not be downloaded. Please try again.');
    }
    const mimeType = (response.headers.get('Content-Type') ?? document.mimeType).split(';')[0].trim();
    return { bytes, mimeType, fileName: document.originalFileName };
  },
};
