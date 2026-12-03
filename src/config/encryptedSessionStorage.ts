import aesjs from 'aes-js';

// Keeps the Supabase login session encrypted on the phone.
//   - the session itself is encrypted with AES-256 (CTR mode) and saved in normal storage
//     (AsyncStorage), because secure storage has a small size limit;
//   - the encryption key is saved in the phone's secure storage (iOS Keychain / Android Keystore).
// Every save uses a new random key and a new random counter (IV), so the same key and IV are
// never used twice.
//
// The stores and the random generator are passed in, so this file has no phone-only imports and
// can be unit tested (see encryptedSessionStorage.test.ts). authStorage.native.ts connects the real ones.

// The part of AsyncStorage / SecureStore this file needs.
export type KeyValueStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export type EncryptedStorageDeps = {
  secureStore: KeyValueStore; // holds the encryption keys
  dataStore: KeyValueStore; // holds the encrypted sessions
  randomBytes: (count: number) => Uint8Array;
};

// Saved format: "v1:<counter in hex>:<encrypted data in hex>"
const FORMAT_VERSION = 'v1';
// Added inside the encrypted text. If it is missing after decrypting, the key does not belong to
// this data (for example one of the two saves failed), and the session is treated as logged out.
// It detects mismatches and damage; it is not a full tamper-proof signature.
const CHECK_PREFIX = 'mf1|';

const KEY_BYTES = 32; // AES-256
const COUNTER_BYTES = 16;

export function encryptText(plainText: string, key: Uint8Array, counter: Uint8Array): string {
  const aesCtr = new aesjs.ModeOfOperation.ctr(key, new aesjs.Counter(counter));
  const encrypted = aesCtr.encrypt(aesjs.utils.utf8.toBytes(CHECK_PREFIX + plainText));
  return [FORMAT_VERSION, aesjs.utils.hex.fromBytes(counter), aesjs.utils.hex.fromBytes(encrypted)].join(':');
}

// Returns the original text, or null if the saved value is damaged or does not match the key.
export function decryptText(saved: string, key: Uint8Array): string | null {
  const parts = saved.split(':');
  if (parts.length !== 3 || parts[0] !== FORMAT_VERSION) return null;
  try {
    const counter = aesjs.utils.hex.toBytes(parts[1]);
    if (counter.length !== COUNTER_BYTES || key.length !== KEY_BYTES) return null;
    const aesCtr = new aesjs.ModeOfOperation.ctr(key, new aesjs.Counter(counter));
    const text = aesjs.utils.utf8.fromBytes(aesCtr.decrypt(aesjs.utils.hex.toBytes(parts[2])));
    return text.startsWith(CHECK_PREFIX) ? text.slice(CHECK_PREFIX.length) : null;
  } catch {
    return null;
  }
}

// The storage object given to the Supabase client (getItem / setItem / removeItem).
export function createEncryptedStorage({ secureStore, dataStore, randomBytes }: EncryptedStorageDeps) {
  async function removeItem(name: string): Promise<void> {
    await dataStore.removeItem(name);
    await secureStore.removeItem(name);
  }

  return {
    async getItem(name: string): Promise<string | null> {
      const saved = await dataStore.getItem(name);
      if (saved === null) return null;
      const keyHex = await secureStore.getItem(name);
      const text = keyHex ? decryptText(saved, aesjs.utils.hex.toBytes(keyHex)) : null;
      // unreadable: remove it, so the user simply has to log in again
      if (text === null) await removeItem(name);
      return text;
    },

    async setItem(name: string, value: string): Promise<void> {
      const key = randomBytes(KEY_BYTES);
      const counter = randomBytes(COUNTER_BYTES);
      const saved = encryptText(value, key, counter);
      await secureStore.setItem(name, aesjs.utils.hex.fromBytes(key));
      await dataStore.setItem(name, saved);
    },

    removeItem,
  };
}
