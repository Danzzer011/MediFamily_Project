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
- Supabase: apply `20261207000100_symptom_voice.sql` **after** the symptoms migration.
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

## Manual validation still required

Use synthetic entries and recordings only. On a real Android/iOS device, check permission refusal
and recovery, start/stop, playback/replay, replacement, deletion, 120-second auto-stop, navigation
away while preparing/recording, backgrounding, microphone interruption, and local persistence
after restarting. Apply SQL on the test project and check profile owner/member/outsider/revoked
access, wrong profile/symptom paths, MIME/size rejection, and expired playback URLs.

Docs consulted: [SDK 57 Audio](https://docs.expo.dev/versions/v57.0.0/sdk/audio/),
[SDK 57 FileSystem](https://docs.expo.dev/versions/v57.0.0/sdk/filesystem.md).
