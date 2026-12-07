import { AppError } from '../models/errors';
import type { DiaryBackup } from '../models/symptomBackup';

export type DriveBackupRepository = {
  upload(accessToken: string | null, backup: DiaryBackup, signal?: AbortSignal): Promise<string>;
};

// No Google login or app session state here; HTTP is injected for unit tests.
export function createDriveBackupRepository(request: typeof fetch): DriveBackupRepository {
  return {
    async upload(accessToken, backup, signal) {
      if (!accessToken) throw new AppError('auth', 'Google Drive is not signed in. Sign in and try again.');
      let response: Response;
      try {
        // JSON.stringify escapes user newlines, so diary text cannot insert MIME boundaries.
        const boundary = 'medifamily_symptom_backup';
        const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: backup.name, mimeType: 'application/json' })}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${backup.json}\r\n--${boundary}--\r\n`;
        // Small multipart backups only. Avoid an opaque server failure for oversized diaries.
        if (new TextEncoder().encode(body).byteLength > 5 * 1024 * 1024) throw new AppError('validation', 'This diary is too large for a single backup (5 MiB maximum).');
        response = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
          method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body, signal,
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (signal?.aborted) throw new AppError('unknown', 'Backup cancelled.');
        throw new AppError('offline', 'Could not reach Google Drive. Check your internet connection and try again.');
      }
      if (response.status === 401) throw new AppError('auth', 'Google Drive sign-in expired. Sign in again.');
      if (response.status === 403) throw new AppError('not_allowed', 'Google Drive refused this backup. Check drive.file consent and your Drive storage.');
      if (!response.ok) throw new AppError('unknown', `Google Drive could not save the backup (HTTP ${response.status}). Try again.`);
      try {
        const data: unknown = await response.json();
        if (data && typeof data === 'object' && 'id' in data && typeof data.id === 'string' && data.id) return data.id;
      } catch { /* A success response without an ID is not a confirmed backup. */ }
      throw new AppError('unknown', 'Google Drive returned an unexpected response. Check Drive before retrying to avoid duplicate backups.');
    },
  };
}
export const driveBackupRepository = createDriveBackupRepository((...args) => fetch(...args));
