import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { Platform, TurboModuleRegistry, type TurboModule } from 'react-native';
import { createDriveSignInRepository, getDriveSetupMessage } from './driveSignInRepository';

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: jest.fn(), hasPlayServices: jest.fn(async () => true),
    signIn: jest.fn(async () => ({ type: 'success', data: { scopes: ['https://www.googleapis.com/auth/drive.file'] } })),
    getTokens: jest.fn(async () => ({ accessToken: 'synthetic-token' })),
  },
  isSuccessResponse: (response: { type: string }) => response.type === 'success',
}));

type GoogleModule = typeof import('@react-native-google-signin/google-signin');

let native: jest.Mocked<GoogleModule['GoogleSignin']>;
let signIn: ReturnType<typeof createDriveSignInRepository>;
const originalWeb = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID;
const originalIos = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
let nativeAvailable = true;
beforeEach(() => {
  nativeAvailable = true;
  const originalGet = TurboModuleRegistry.get;
  jest.spyOn(TurboModuleRegistry, 'get').mockImplementation((name) => name === 'RNGoogleSignin' ? (nativeAvailable ? {} as TurboModule : null) : originalGet(name));
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID = 'synthetic-client';
  delete process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
  native = jest.mocked(jest.requireMock<GoogleModule>('@react-native-google-signin/google-signin').GoogleSignin);
  signIn = createDriveSignInRepository(async () => jest.requireMock<GoogleModule>('@react-native-google-signin/google-signin'));
  native.signIn.mockResolvedValue({ type: 'success', data: { user: { id: 'synthetic', name: 'Demo', email: 'demo@example.invalid', photo: null, familyName: null, givenName: null }, scopes: ['https://www.googleapis.com/auth/drive.file'], idToken: null, serverAuthCode: null } });
});
afterEach(() => {
  jest.restoreAllMocks();
  if (originalWeb === undefined) delete process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID;
  else process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID = originalWeb;
  if (originalIos === undefined) delete process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
  else process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID = originalIos;
});
test('missing client ID gives a setup message and never invokes Google', async () => {
  delete process.env.EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID;
  expect(getDriveSetupMessage()).toContain('not configured');
  await expect(signIn.signIn()).rejects.toMatchObject({ code: 'validation' });
  expect(native.signIn).not.toHaveBeenCalled();
});
test('missing native module (Expo Go or old build) gives a development-build message', () => {
  nativeAvailable = false;
  expect(getDriveSetupMessage()).toContain('development build');
});
test('requests only drive.file as its additional API scope, without offline access', async () => {
  expect(await signIn.signIn()).toBe('synthetic-token');
  expect(native.configure).toHaveBeenCalledWith({ webClientId: 'synthetic-client', iosClientId: undefined, scopes: ['https://www.googleapis.com/auth/drive.file'], offlineAccess: false });
});
test('cancelled sign-in returns no token', async () => {
  native.signIn.mockResolvedValue({ type: 'cancelled', data: null });
  expect(await signIn.signIn()).toBeNull();
  expect(native.getTokens).not.toHaveBeenCalled();
});
test('legacy cancellation is also handled', async () => {
  native.signIn.mockRejectedValue({ code: '12501' });
  expect(await signIn.signIn()).toBeNull();
});
test('network failure is shown without exposing SDK details', async () => {
  native.signIn.mockRejectedValue({ code: 'NETWORK_ERROR', message: 'internal detail' });
  await expect(signIn.signIn()).rejects.toMatchObject({ code: 'offline' });
});
test('native OAuth errors give a retry/setup message', async () => {
  native.signIn.mockRejectedValue({ code: 'DEVELOPER_ERROR' });
  await expect(signIn.signIn()).rejects.toMatchObject({ code: 'auth' });
});
test('a user who declines drive.file does not supply an upload token', async () => {
  native.signIn.mockResolvedValue({ type: 'success', data: { user: { id: 'synthetic', name: null, email: 'demo@example.invalid', photo: null, familyName: null, givenName: null }, scopes: [], idToken: null, serverAuthCode: null } });
  await expect(signIn.signIn()).rejects.toMatchObject({ code: 'not_allowed' });
  expect(native.getTokens).not.toHaveBeenCalled();
});
