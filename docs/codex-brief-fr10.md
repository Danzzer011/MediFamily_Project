# Brief for Codex: FR10 voice diary and Google Drive backup

Written by Claude Code at Saged's request. You (Codex) build these two; Claude built the rest of FR10.

## Where to work

- Only in `C:\Users\saged\Projects\MediFamily_codex`, branch `feature/saged-voice-drive` (already created, `npm ci` done).
- Do not touch `C:\Users\saged\Projects\MediFamily_Project`.
- Commit locally. Never push, merge or open a pull request.

## Read first

- `AGENTS.md` / `README.md` in the repo, and `package.json` for the Expo SDK version (57).
  Read the matching Expo docs (https://docs.expo.dev/versions/v57.0.0/) before using any Expo API.
- The existing FR10 code: `src/models/Symptom*.ts`, `src/models/symptom*.ts`, `src/repositories/*ymptom*`,
  `src/viewmodels/symptoms/`, `src/views/symptoms/`, `supabase/HANDOFF.md`.

## Rules

- Same MVVM layering as the existing code: models, repositories (demo and Supabase), viewmodels, views. Reuse the shared components.
- This is a university project and the student must explain the code in a viva: keep it small and plain.
- Do not edit other members' features (medications, appointments, measurements, documents, sharing, auth).
  Shared files may only get the small additions a new screen needs (route registration, one button).
- Synthetic data only. No keys, client secrets or tokens in the code or git.
- Install libraries only with `npx expo install`.

## Task 1: voice diary (microphone)

- Record, play, re-record and delete one voice note on a saved symptom entry (use `expo-audio`).
- Handle: permission denied, recording failure, a maximum length (2 minutes), leaving the screen while recording.
- Keep the audio private. Demo mode keeps it on the device. For Supabase, add a NEW migration (private storage
  bucket and policies that follow the existing `has_profile_access` rules). Do not edit existing migrations.
- Unit tests for the validation and state logic.
- Commit when `npx jest`, `npx tsc --noEmit` and `npx expo lint` all pass.

## Task 2: Google Drive backup

- A "Back up to Google Drive" screen that uploads the profile's symptom diary (reuse `buildReportHtml` or JSON)
  using the narrowest scope, `drive.file`.
- Handle: not signed in, cancelled sign-in, no network, API error.
- It needs a Google OAuth client ID that does not exist yet, and may need a development build instead of Expo Go.
  Check the current docs, put the upload logic behind a small repository with tests, read the client ID from an
  environment variable, and show a clear "not configured" message when it is missing. Do not create Google
  accounts or projects. A teammate also uses Google sign-in (Google Calendar), so keep your sign-in code separate and small.
- Commit separately from task 1.

## AI log (required by the module)

Add "Entry 3" to `docs/ai-log-saged.md` in the same format as the entries above it: tool and model, the prompts
verbatim (the message you were sent, and that it pointed you to this file), what you produced, checks you ran with
real results, and what you did not check. Leave "Critical analysis" and "Rationale" blank for Saged.
Commit this brief with your first commit.

## When you finish

Reply with the commit hashes, test results, anything not working or not verified, and what Saged must do by hand.
