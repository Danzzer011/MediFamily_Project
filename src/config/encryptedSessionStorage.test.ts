import { describe, expect, it } from '@jest/globals';
import { randomBytes } from 'crypto';

import { createEncryptedStorage, decryptText, encryptText, type KeyValueStore } from './encryptedSessionStorage';

// In-memory stand-ins for SecureStore and AsyncStorage, so we can look at what is really saved.
function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (name) => data.get(name) ?? null,
    setItem: async (name, value) => {
      data.set(name, value);
    },
    removeItem: async (name) => {
      data.delete(name);
    },
  };
}

function setup() {
  const secureStore = memoryStore();
  const dataStore = memoryStore();
  const storage = createEncryptedStorage({
    secureStore,
    dataStore,
    randomBytes: (count) => new Uint8Array(randomBytes(count)),
  });
  return { secureStore, dataStore, storage };
}

// Synthetic session, shaped like the one Supabase saves (no real token).
const SESSION = JSON.stringify({ access_token: 'synthetic-access', user: { email: 'test.a@example.com' } });
const NAME = 'sb-test-auth-token';

describe('encrypted session storage', () => {
  it('gives back exactly the session that was saved', async () => {
    const { storage } = setup();
    await storage.setItem(NAME, SESSION);
    expect(await storage.getItem(NAME)).toBe(SESSION);
  });

  it('never saves the session as readable text', async () => {
    const { storage, dataStore, secureStore } = setup();
    await storage.setItem(NAME, SESSION);
    const saved = dataStore.data.get(NAME) ?? '';
    expect(saved.startsWith('v1:')).toBe(true);
    expect(saved).not.toContain('synthetic-access');
    expect(saved).not.toContain('test.a@example.com');
    // the key is kept apart from the data, in secure storage (32 bytes = 64 hex characters)
    expect(secureStore.data.get(NAME)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('uses a new key and counter for every save', async () => {
    const { storage, dataStore, secureStore } = setup();
    await storage.setItem(NAME, SESSION);
    const first = { data: dataStore.data.get(NAME), key: secureStore.data.get(NAME) };
    await storage.setItem(NAME, SESSION);
    expect(dataStore.data.get(NAME)).not.toBe(first.data);
    expect(secureStore.data.get(NAME)).not.toBe(first.key);
    expect(await storage.getItem(NAME)).toBe(SESSION);
  });

  it('returns null when nothing is saved', async () => {
    const { storage } = setup();
    expect(await storage.getItem(NAME)).toBeNull();
  });

  it('removes both the encrypted session and its key on log out', async () => {
    const { storage, dataStore, secureStore } = setup();
    await storage.setItem(NAME, SESSION);
    await storage.removeItem(NAME);
    expect(dataStore.data.has(NAME)).toBe(false);
    expect(secureStore.data.has(NAME)).toBe(false);
    expect(await storage.getItem(NAME)).toBeNull();
  });

  it('treats a missing key as logged out and clears the leftover data', async () => {
    const { storage, dataStore, secureStore } = setup();
    await storage.setItem(NAME, SESSION);
    secureStore.data.delete(NAME);
    expect(await storage.getItem(NAME)).toBeNull();
    expect(dataStore.data.has(NAME)).toBe(false);
  });

  it('treats a key from another save as logged out', async () => {
    const { storage, secureStore } = setup();
    await storage.setItem(NAME, SESSION);
    secureStore.data.set(NAME, 'ab'.repeat(32));
    expect(await storage.getItem(NAME)).toBeNull();
    expect(secureStore.data.has(NAME)).toBe(false);
  });

  it('treats damaged saved data as logged out', async () => {
    const { storage, dataStore } = setup();
    await storage.setItem(NAME, SESSION);
    dataStore.data.set(NAME, 'not-an-encrypted-session');
    expect(await storage.getItem(NAME)).toBeNull();
  });
});

describe('encryptText / decryptText', () => {
  const key = new Uint8Array(randomBytes(32));
  const counter = new Uint8Array(randomBytes(16));

  it('keeps non-English text intact', () => {
    const text = 'Allergie: Pénicilline – حساسية';
    expect(decryptText(encryptText(text, key, counter), key)).toBe(text);
  });

  it('rejects a wrong format version or a short counter', () => {
    const saved = encryptText('x', key, counter);
    expect(decryptText(saved.replace(/^v1/, 'v9'), key)).toBeNull();
    expect(decryptText(`v1:00ff:${saved.split(':')[2]}`, key)).toBeNull();
  });
});
