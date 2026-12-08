# Auth initialisation and routing – test results (8 Dec 2026)

Issue (Task 11B): opening a protected deep link with a fresh page load sent a signed-in user to the home screen.
Cause: `RootNavigator` chose the routes while the saved session was still loading (`account` was `null`), so the
`(app)` guard was false; when the session arrived the guard flipped and the router went to the `(app)` start page,
losing the requested URL.

Fix:
- `src/app/_layout.tsx` – `RootNavigator` renders nothing until `isLoading` is false (phones keep the splash screen
  up; web shows a blank page). The `Stack.Protected` guards are unchanged.
- `src/context/sessionTracking.ts` (new) – `trackSession()`: stays loading until the saved session is read or an auth
  event arrives; a slow first read never overwrites a newer auth event (e.g. logout); read errors count as logged
  out; nothing is reported after the provider unmounts.
- `src/context/SessionContext.tsx` – uses `trackSession()`.

Environment: web (Expo dev server, static output), Supabase mode, test project, synthetic account B.

| # | Test | Expected | Result |
|---|---|---|---|
| 1 | Before the fix: signed in, fresh load of `/profiles/<id>/health` | – | ended on `/` (bug reproduced) |
| 2 | Signed in, fresh load of `/profiles/<id>/health` | health page | PASS |
| 3 | Reload on that page | same page | PASS |
| 4 | Signed in, fresh load of `/profiles/<id>/sharing` | sharing page | PASS |
| 5 | Logout | Log in page, saved session removed | PASS |
| 6 | Logged out, fresh load of `/profiles/<id>/health` | `/login`, no data requests | PASS (0 `/rest/v1/` requests) |
| 7 | Server HTML for a protected URL | no protected content | PASS |
| 8 | Log in again, fresh load of `/profiles/<id>/edit` | edit page with the profile's data | PASS |
| 9 | Browser console | no errors | PASS |
| 10 | Unit tests (`trackSession`: loading, restore, no session / read error, stale read vs logout, login/logout, stop) | pass | 6/6 |

Totals: unit tests 66/66, `npx tsc --noEmit` and `npx expo lint` pass.

## Round 2 (Mohab's approval): return after login and back navigation

Added:
- `src/models/redirectDestination.ts` – `toSafeDestination` (only this app's protected pages, from a fixed list; rejects
  other websites, `//`, `\`, `..`, encoded characters, unknown pages, `/`, `/login`, `/register`; drops `?query`/`#fragment`),
  `urlToAppPath` (web, `myfirstapp://`, Expo Go `exp://…/--/`), `resolveDestination` (checks the user can still open the profile).
- `src/viewmodels/auth/useReturnAfterLogin.ts` – remembers a protected link opened while logged out; after login opens it
  on top of the profiles list if still allowed, otherwise stays on the list. The link that started the app counts once only.
- `src/app/_layout.tsx` – calls `useReturnAfterLogin` (one line). `src/app/(app)/_layout.tsx` – `unstable_settings = { initialRouteName: 'index' }`.

| # | Test | Expected | Result |
|---|---|---|---|
| 11 | Signed in, fresh load of `/profiles/<id>/health` | back arrow to the profiles list | PASS ("Family profiles, back" → list) |
| 12 | Logged out, open `/profiles/<id>/sharing`, log in | sharing page, back arrow to `/` | PASS |
| 13 | Logged out, open `/profiles/<no access>/health`, log in | profiles list | PASS |
| 14 | Browser console | no errors | PASS |
| 15 | Unit tests `redirectDestination` (accepted pages; query/fragment; external, scheme, `//`, `\`; unknown/`..`/encoded/too long; link parsing; access kept / lost / offline; no check for unsafe or New profile) | pass | 11/11 |

Totals: unit tests 77/77, `npx tsc --noEmit` and `npx expo lint` pass.

Notes:
- After going back from a directly opened page the address showed `/?profileId=…` (expo-router passes the param to the
  list). Fixed 8 Dec: the list removes params it was given once it is on screen; re-checked on web (link to
  `/profiles/<id>/health` → back → address `/`; list → profile → back still `/`).
- Phones not re-tested (same code; links use `myfirstapp://` or Expo Go `exp://…/--/`, covered by unit tests).
- Integration: Mohab's `AppointmentReminderCoordinator` in `src/app/_layout.tsx` – keep both; this change only adds the
  `useReturnAfterLogin` import and call inside `RootNavigator`.

## Round 3 (Mohab): keep `?documentId=` on the documents page; web launch-link fix

Changed:
- `src/models/redirectDestination.ts` – on `/profiles/<id>/documents` only, keeps `documentId` when it appears exactly once
  and is a uuid (stored lower-case). Every other parameter, an invalid / encoded / repeated `documentId`, and `documentId`
  on any other page are dropped; the page itself is still checked against the fixed list and the profile access check.
- `src/viewmodels/auth/useReturnAfterLogin.ts` – **bug found in testing**: on web, `Linking.getInitialURL()` returns the
  *current* address, which the router may already have changed to `/login`, so the return worked only by timing.
  The address is now read on the first render (before any page is shown). Phones still use the real launch link.

| # | Test | Expected | Result |
|---|---|---|---|
| 16 | Logged out, open `/profiles/<id>/documents?next=https://evil.example&documentId=<UPPER-CASE uuid>#x`, log in | `/profiles/<id>/documents?documentId=<lower-case uuid>`, back arrow to `/` | PASS (before the launch-link fix: ended on `/`) |
| 17 | Browser console | no errors | PASS |
| 18 | Unit tests: valid id kept (lower-cased, other params dropped); invalid/empty/encoded/`..`/repeated/wrong-case name dropped; not kept on other pages; survives a web link + access check | pass | 4/4 (2 fail on the previous code) |

Totals: unit tests 81/81, `npx tsc --noEmit` and `npx expo lint` pass.
Note: the documents page itself still shows "Your session has ended" in Supabase mode because in this branch
`documentRepository` is the Phase 1 demo repository; that is replaced by Mohab's Supabase documents module.
