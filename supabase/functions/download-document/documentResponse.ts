// Pure helpers for the download-document Edge Function. No Deno or Node APIs, so the same file runs
// in the Edge Function and in the app's Jest tests. Everything that reaches a response header from
// stored data (MIME type, file name) is treated as untrusted and normalised here.

/** The five canonical types (same list as SUPPORTED_FILE_TYPES and the medical-documents bucket). */
export const DOWNLOADABLE_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf'] as const;

const EXTENSION_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True only for a canonical UUID string (the document id). */
export function isDocumentId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * The Content-Type to send. Only a canonical type from the allow-list is passed through;
 * anything else (including a missing or odd value) becomes application/octet-stream.
 */
export function safeContentType(mimeType: unknown): string {
  if (typeof mimeType !== 'string') return 'application/octet-stream';
  const normalised = mimeType.trim().toLowerCase();
  return (DOWNLOADABLE_TYPES as readonly string[]).includes(normalised) ? normalised : 'application/octet-stream';
}

/**
 * A download file name built from the untrusted stored name: no path parts, no control characters,
 * no quotes or backslashes, at most 150 characters, never empty. The extension follows the safe type.
 */
export function safeFileName(originalName: unknown, contentType: string): string {
  const raw = typeof originalName === 'string' ? originalName : '';
  const lastPart = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  let name = lastPart.replace(/[\u0000-\u001f\u007f"\\;]/g, '').replace(/\s+/g, ' ').trim();
  name = name.replace(/^\.+/, ''); // no hidden-file or ".." names
  if (!name) name = 'document';
  const extension = EXTENSION_BY_TYPE[contentType];
  if (extension && !name.toLowerCase().endsWith(`.${extension}`)) {
    name = `${name.replace(/\.[A-Za-z0-9]{1,5}$/, '')}.${extension}`;
  }
  if (name.length > 150) {
    const suffix = extension ? `.${extension}` : '';
    name = name.slice(0, 150 - suffix.length) + suffix;
  }
  return name;
}

/**
 * Content-Disposition for an attachment: an ASCII-only fallback name plus the RFC 5987
 * UTF-8 name, so non-Latin names survive without allowing header injection.
 */
export function contentDisposition(fileName: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/** Headers on every response (file or error): never cached anywhere, never sniffed or rendered. */
export function noStoreHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    Vary: 'Authorization',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  };
}

/** CORS for the app (bearer tokens only, no cookies, so no credentialed CORS is needed). */
export function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length, Content-Type',
    'Access-Control-Max-Age': '600',
  };
}

export type DownloadErrorCode = 'validation' | 'auth' | 'not_found' | 'method_not_allowed' | 'unknown';

/** HTTP status for each error code. Missing, inaccessible and pending documents all share 404. */
export function statusFor(code: DownloadErrorCode): number {
  switch (code) {
    case 'validation':
      return 400;
    case 'auth':
      return 401;
    case 'not_found':
      return 404;
    case 'method_not_allowed':
      return 405;
    default:
      return 500;
  }
}
