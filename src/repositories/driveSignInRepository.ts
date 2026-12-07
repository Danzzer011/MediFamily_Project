import { Platform, TurboModuleRegistry } from 'react-native';

import { AppError } from '../models/errors';
import { DRIVE_FILE_SCOPE } from '../models/symptomBackup';

export function getDriveSetupMessage(): string {
  const webClientId = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID;
  const iosClientId = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
  if (!webClientId) return 'Google Drive backup is not configured. Ask the team to set EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID and create a development build.';
  if (Platform.OS === 'web') return 'Google Drive backup is available in the Android or iOS development build.';
  if (Platform.OS === 'ios' && !iosClientId) return 'Google Drive backup is not configured for iOS. Set EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID and rebuild.';
  if (!TurboModuleRegistry.get('RNGoogleSignin')) return 'Google Drive backup requires a development build with Google sign-in. It is unavailable in Expo Go. Rebuild the app after installing the native library.';
  return '';
}

// Used only by FR10. Does not sign into Supabase or change the app's auth repository.
// The native SDK caches Google credentials; this adapter never writes tokens to app storage.
export function createDriveSignInRepository(loadGoogle: () => Promise<typeof import('@react-native-google-signin/google-signin')>) {
  return {
    async signIn(): Promise<string | null> {
      const setup = getDriveSetupMessage();
      if (setup) throw new AppError('validation', setup);
      try {
        // Lazy import lets Expo Go and web render the setup message without loading native code.
        const { GoogleSignin, isSuccessResponse } = await loadGoogle();
        const webClientId = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID;
        const iosClientId = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
        GoogleSignin.configure({ webClientId, iosClientId, scopes: [DRIVE_FILE_SCOPE], offlineAccess: false });
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
        const result = await GoogleSignin.signIn();
        if (!isSuccessResponse(result)) return null;
        if (!result.data.scopes.includes(DRIVE_FILE_SCOPE)) throw new AppError('not_allowed', 'Allow access to files created by this app to back up your diary.');
        const { accessToken } = await GoogleSignin.getTokens();
        if (!accessToken) throw new AppError('auth', 'Google Drive is not signed in. Please try again.');
        return accessToken;
      } catch (error) {
        if (error instanceof AppError) throw error;
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        if (code === 'SIGN_IN_CANCELLED' || code === '12501') return null;
        if (code === 'NETWORK_ERROR' || code === '7') throw new AppError('offline', 'Google sign-in needs an internet connection. Check your connection and try again.');
        throw new AppError('auth', 'Google sign-in failed. Check your internet connection and the development build OAuth setup, then try again.');
      }
    },
  };
}
export const driveSignInRepository = createDriveSignInRepository(() => import('@react-native-google-signin/google-signin'));
