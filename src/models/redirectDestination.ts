// Where to send a user after logging in, when they first opened a protected link while logged out.
// Only pages of this app are allowed: anything else (another website, a malformed or unknown path)
// is rejected, so a link can never be used to send someone somewhere unexpected.

// one id in a path: letters, digits, '-' and '_' (uuids and the demo ids), never '.', '%', '/' or '\'
const ID = '[A-Za-z0-9_-]{1,64}';

// the protected pages a user may return to (the (app) routes, except the profiles list itself)
const PROTECTED_PAGES = [
  `/profiles/new`,
  `/profiles/${ID}`,
  `/profiles/${ID}/(?:edit|health|sharing|appointments|documents|measurements|stock)`,
  `/profiles/${ID}/medications(?:/new)?`,
  `/profiles/${ID}/medications/${ID}(?:/stock)?`,
  `/profiles/${ID}/prescriptions(?:/new)?`,
  `/profiles/${ID}/prescriptions/${ID}(?:/edit)?`,
].map((pattern) => new RegExp(`^${pattern}$`));

const MAX_LENGTH = 512;

// Returns the path if it is one of this app's protected pages, otherwise null.
// The query string and #fragment are dropped; the path itself must match exactly.
export function toSafeDestination(path: string | null | undefined): string | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_LENGTH) return null;
  const pathOnly = path.split(/[?#]/)[0];
  // must be a path on this app: one leading '/', not '//' (another website) and no '\'
  if (!pathOnly.startsWith('/') || pathOnly.startsWith('//') || pathOnly.includes('\\')) return null;
  const trimmed = pathOnly.length > 1 && pathOnly.endsWith('/') ? pathOnly.slice(0, -1) : pathOnly;
  return PROTECTED_PAGES.some((page) => page.test(trimmed)) ? trimmed : null;
}

// The profile a destination belongs to, or null (for /profiles/new).
export function profileIdOf(destination: string): string | null {
  const id = destination.split('/')[2];
  return id && id !== 'new' ? id : null;
}

// Turns the link that opened the app into a path:
//   web            http://localhost:8081/profiles/abc/health -> /profiles/abc/health
//   app scheme     myfirstapp://profiles/abc/health          -> /profiles/abc/health
//   Expo Go        exp://192.168.1.5:8081/--/profiles/abc     -> /profiles/abc
// Returns null for anything it does not recognise. The result still has to pass toSafeDestination.
export function urlToAppPath(url: string | null | undefined, appScheme: string): string | null {
  if (typeof url !== 'string') return null;
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(url);
  if (!match) return null;
  const [, scheme, host, rest] = match;
  const lowerScheme = scheme.toLowerCase();

  if (lowerScheme === 'http' || lowerScheme === 'https') return rest.startsWith('/') ? rest : null;
  if (lowerScheme === 'exp' || lowerScheme === 'exps') {
    const marker = rest.indexOf('/--/');
    return marker === -1 ? null : rest.slice(marker + 3);
  }
  if (lowerScheme === appScheme.toLowerCase()) return `/${host}${rest}`;
  return null;
}

// Decides where to go after login: the destination, but only if the user can still open that
// profile (checkAccess throws when they cannot, e.g. 'not_found' for a revoked or deleted profile).
// Returns null when the user should simply stay on the profiles list.
export async function resolveDestination(
  destination: string | null,
  checkAccess: (profileId: string) => Promise<unknown>,
): Promise<string | null> {
  const safe = toSafeDestination(destination);
  if (!safe) return null;
  const profileId = profileIdOf(safe);
  if (!profileId) return safe;
  try {
    await checkAccess(profileId);
    return safe;
  } catch {
    return null;
  }
}
