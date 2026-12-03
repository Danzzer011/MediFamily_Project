# Phone test (Expo Go, Android) - 3 Dec 2026

Expo Go 57.0.9 (SDK 57) on an Android phone, same Wi-Fi as the dev PC (`npx expo start --lan`), Supabase mode,
test project `medifamily-test`. Synthetic account B (`test.b.mf@example.com`). Password typed by the tester, not recorded.
Checks the encrypted session storage (`src/config/encryptedSessionStorage.ts`, `authStorage.native.ts`).

| # | Test | Expected | Result |
|---|------|----------|--------|
| P1 | Log in as B | Family profiles list with "Case32 Test Person" | PASS |
| P2 | Swipe Expo Go away (app fully closed), reopen the project | Still logged in, profile list shown, no login screen | PASS |
| P3 | Log out, swipe the app away, reopen | Login screen (session and key removed) | PASS |

## Other problem seen on the phone (not caused by this change)

On start, Expo Go shows **"Uncaught Error: Cannot find native module 'ExpoTopicSubscriptionModule'"** from
`src/services/notificationService.ts:1` (`import * as Notifications from 'expo-notifications'`), reached through
`medicationReminders.ts` → `useProfileDetailsViewModel.ts` / `useSharingViewModel.ts` / `useMedicationsViewModel.ts`.
Because that import fails, the routes `profiles/[profileId]/index`, `profiles/[profileId]/sharing` and
`profiles/[profileId]/medications/index` report "missing the required default export", so those screens will not open in
Expo Go on Android. Login and the profiles list (used above) are not affected.

The import has been in `main` since `075eec4` (medications module); it is not part of the Supabase foundation changes.
Owner: medications/notifications module. Not changed here.
