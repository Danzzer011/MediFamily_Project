import type { ConfigContext, ExpoConfig } from 'expo/config';

// Android uses package name + signing SHA-1 in Google Console. iOS needs its URL scheme.
// No placeholder client ID is baked into a build when OAuth is not configured.
export default ({ config }: ConfigContext): ExpoConfig => {
  const iosClientId = process.env.EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID;
  const plugins = [...(config.plugins ?? [])];
  if (iosClientId?.endsWith('.apps.googleusercontent.com')) {
    plugins.push(['@react-native-google-signin/google-signin', {
      iosUrlScheme: `com.googleusercontent.apps.${iosClientId.replace('.apps.googleusercontent.com', '')}`,
    }]);
  }
  return { ...config, name: config.name ?? 'my-first-app', slug: config.slug ?? 'my-first-app', plugins };
};
