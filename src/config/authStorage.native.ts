// On Android and iOS the login session is saved encrypted: the key in the phone's secure storage
// (Keychain / Keystore), the encrypted session in AsyncStorage. The user stays logged in after
// closing the app. The web uses authStorage.ts instead (Metro picks the right file automatically).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { createEncryptedStorage } from './encryptedSessionStorage';

// The key can only be read while the phone is unlocked and is never copied to another device.
const secureOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export const authStorage = createEncryptedStorage({
  secureStore: {
    getItem: (name) => SecureStore.getItemAsync(name, secureOptions),
    setItem: (name, value) => SecureStore.setItemAsync(name, value, secureOptions),
    removeItem: (name) => SecureStore.deleteItemAsync(name, secureOptions),
  },
  dataStore: {
    getItem: (name) => AsyncStorage.getItem(name),
    setItem: (name, value) => AsyncStorage.setItem(name, value),
    removeItem: (name) => AsyncStorage.removeItem(name),
  },
  randomBytes: getRandomBytes,
});
