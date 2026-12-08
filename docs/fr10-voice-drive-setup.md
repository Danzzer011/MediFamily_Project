# FR10 voice diary and Drive backup

## Voice diary

Open a saved symptom, then **Voice diary**. Android and iOS only; web shows an availability message.
Record, stop and save, play, re-record, or delete. Re-record saves the replacement before removing
the previous local note. Leaving/backgrounding discards unfinished recording. The microphone stops
at 120 seconds, with a native duration limit plus a JavaScript timer. A permission refusal points
the user to device settings. Interrupted recordings and save/play failures have retry messages.

- Demo: audio is copied from cache to the app's private documents directory. Only its local URI
  is saved in AsyncStorage, keyed by demo account/profile/symptom. Audio is never uploaded.
  Existing demo diary entries themselves still follow the pre-existing in-memory demo lifecycle.
- Supabase: apply `20261208130100_symptom_voice.sql` **after** the symptoms migration, then `20261208130200_symptom_voice_uploads.sql`.
  It creates the private `symptom-voice` bucket (5 MiB, `audio/mp4`) and policies for the exact
  `{profile_id}/{symptom_id}/voice.m4a` object, requiring an existing symptom and
  `has_profile_access`. Upload uses an ArrayBuffer, not React Native Blob/FormData.
- Playback requests a fresh signed URL, valid for five minutes. A URL already issued can remain
  usable until expiry after access is revoked. URLs are never persisted or included in backups.
- Deleting the parent symptom/profile immediately prevents new access through the policies.
  Orphan audio bytes (and orphan local files after deleting demo symptoms) require later cleanup;
  do not delete `storage.objects` rows with SQL. Use the Storage API for server cleanup.
- The config plugin declares the microphone purpose and disables background audio/recording.
  Rebuild native apps after plugin changes. Expo Go must match SDK 57 and include `expo-audio`.

## Google Drive backup

From symptom history, open **Back up to Google Drive** (also available for an empty diary).
The screen describes the export before the user chooses **Sign in and back up**. The upload
creates one new JSON file containing all the selected profile's diary entries and basic profile
identity/time zone. It does not upload audio, signed URLs, medications, or other profile health data.
There is no automatic backup, restore/import, or file sharing. A backup is a separate copy;
deleting an entry in MediFamily does not delete copies in Google Drive. Keep test data synthetic.

Setup for the teammate responsible for Google Cloud (Codex did not create a project/account):

1. Enable the Google Drive API in the team's project. Configure the consent screen and test users.
   Declare `https://www.googleapis.com/auth/drive.file`, the only additional Google API scope
   this adapter requests. The sign-in SDK also uses its basic identity scopes. It never requests
   full Drive or Calendar access, offline server access, or a client secret.
2. Create a **Web application** OAuth client and put its public client ID in the ignored
   `.env.local` as `EXPO_PUBLIC_DRIVE_GOOGLE_WEB_CLIENT_ID`. The Web client ID is used by the
   native SDK; this implementation does not provide browser sign-in.
3. Android: agree on the team's `android.package` in app config, create an Android OAuth client
   with that package and the development build signing certificate SHA-1. Repeat for production
   signing when needed. No Android client ID or signing secret belongs in JavaScript.
4. iOS: agree on `ios.bundleIdentifier`, create its iOS OAuth client, and set
   `EXPO_PUBLIC_DRIVE_GOOGLE_IOS_CLIENT_ID`. `app.config.ts` adds the native plugin with the
   reversed client ID URL scheme only when the iOS ID is present. It leaves existing app config
   intact and needs no Firebase config file. Android autolinking does not need this iOS plugin.
5. Build/install a native development build with these settings (`npx expo run:android`, or an
   iOS build on macOS/EAS). Restart Metro after changing environment variables; rebuild when
   changing native config. Use the same environment values for local/EAS builds.
   **Expo Go cannot run this Google sign-in library.** Missing client IDs and missing native
   code show setup messages and disable the upload action. Web displays native availability.
6. Sign in as a consent-screen test user. Confirm a JSON backup appears in the selected Drive,
   inspect its contents/Unicode, then delete the synthetic test file manually.

`driveSignInRepository.ts` is separate from app authentication and the teammate's Calendar work;
`driveBackupRepository.ts` only handles HTTP. The native Google SDK is a singleton: if Calendar
later uses the same SDK, coordinate its configuration and requested scopes with that teammate.
This feature never calls global Google sign-out/revoke and never stores access tokens itself.
It asks for consent on an explicit action and keeps the returned token within that operation.

The uploader uses Drive multipart upload, capped at 5 MiB including metadata; it displays a
validation message for larger exports. Expired login, permission/API failures and failed network
requests have user messages. Navigating away cancels the request and prevents an outstanding
sign-in from starting an upload. A dropped connection may leave a successfully created file
without confirmation: check Drive before retrying. Each retry creates a new file.

Docs consulted: [Expo Google authentication](https://docs.expo.dev/guides/google-authentication/),
[native Google sign-in Expo setup](https://react-native-google-signin.github.io/docs/setting-up/expo),
[native sign-in API](https://react-native-google-signin.github.io/docs/original),
[Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth),
[Drive uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads).
The installed library's Original API uses Android's deprecated legacy SDK, which the current
library docs describe as still functional. Native build/device compatibility needs validation;
the paid Universal API was not used.

## Manual validation still required

Use synthetic entries and recordings only. On a real Android/iOS device, check permission refusal
and recovery, start/stop, playback/replay, replacement, deletion, 120-second auto-stop, navigation
away while preparing/recording, backgrounding, microphone interruption, and local persistence
after restarting. Apply SQL on the test project and check profile owner/member/outsider/revoked
access, wrong profile/symptom paths, MIME/size rejection, and expired playback URLs.
For Drive, test missing config, SDK availability, cancellation, denied consent, offline sign-in
and upload, expired sign-in, API errors, successful export, and navigation during sign-in/upload.
Real Google OAuth, native builds, and actual Drive uploads were not run without client IDs.

Docs consulted: [SDK 57 Audio](https://docs.expo.dev/versions/v57.0.0/sdk/audio/),
[SDK 57 FileSystem](https://docs.expo.dev/versions/v57.0.0/sdk/filesystem.md).
