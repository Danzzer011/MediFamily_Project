# AI engineering log: Saged Ehab (244694)

## Entry 1: FR10 symptom tracker (first version)

- **Date:** 7 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5
- **Module / feature:** FR10 health diary and symptom tracker (history, add/edit, analytics)
- **Specification given to the AI:** the team work plan (`T2SEMA.pdf`), page 5, "Saged: Health diary & symptom tracker"

### Prompts (verbatim, in order)

1. `@"C:\Users\saged\Downloads\medifamily_phase1.pdf" @"C:\Users\saged\Downloads\T2SEMA.pdf"` (the Phase 1 report and the team plan, with no other text)
2. "lets do my part"
3. "u have all labs and lecs right"
4. "Yes, carry on"

### Output

All the code in the commit that adds this file, on branch `feature/saged`:

- `src/models/Symptom.ts`, `symptomValidation.ts`, `symptomAnalytics.ts` and their two test files
- `src/repositories/symptomRepository.ts`, with demo and Supabase versions
- `src/viewmodels/symptoms/`, `src/views/symptoms/`, `src/app/(app)/profiles/[profileId]/symptoms/`
- `supabase/migrations/20261207000000_symptoms.sql`
- One "Symptoms" tile in `ProfileDetailsScreen.tsx` and four screens registered in `src/app/(app)/_layout.tsx`

### Choices the AI made that the specification did not settle

- Duration is required, in whole minutes, from 0 to 31 days.
- A symptom cannot be dated in the future.
- Severity filter groups are 1–3, 4–6 and 7–10; date filters are 7, 30, 90 days or all.
- The chart shows the average severity per day, for the last 7 days that have entries.
- Names are grouped ignoring capitals and extra spaces.

### Checks the AI ran

- `npx jest`: 68 tests passed (55 existing, 13 new). `npx tsc --noEmit` and `npx expo lint`: no errors.
- In the browser (Expo web, phone size, demo data): history list, empty-form validation messages,
  adding, editing, deleting with confirmation, and analytics totals. No console errors.

### Not checked

- The SQL migration has not been run against any database.
- Supabase mode, a real phone, and the search and filter buttons by hand.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 2: body map and doctor report

- **Date:** 7 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5
- **Module / feature:** FR10 additions: optional body area per entry, body map, area history, doctor report PDF

### Prompts (verbatim, in order)

1. "I want to add features and screens think with me"
2. "I want big features" (the AI proposed: body map, doctor visit report, voice diary, Google Drive backup)
3. "Lets do all ill get codex to help"
4. "U can tell codex what u need directly control my pc and work rogether"

### Output

All the code in the commit that adds this entry:

- Body area added to the model, form, validation, repositories, demo data and the (not yet applied) migration
- `BodyFigure.tsx`, `BodyMapScreen.tsx`, `BodyAreaScreen.tsx`, `DoctorReportScreen.tsx` and their routes
- `symptomReport.ts` (+ test), `useDoctorReportViewModel.ts`
- `expo-print` and `expo-sharing` added with `npx expo install`

### Checks the AI ran

- `npx jest`: 73 tests passed. `npx tsc --noEmit` and `npx expo lint`: no errors.
- Browser (demo data): body map counts, tapping the head opens its entries, report totals.
- Browser console shows "Unknown event handler property" warnings from `react-native-svg` on the web only.

### Not checked

- Creating and sharing the PDF (needs a phone), the body map on a phone, the SQL migration, Supabase mode.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 3: voice diary and Google Drive backup

- **Date:** 7 December 2026
- **Tool / model:** Codex (OpenAI), GPT-6 (exact deployed variant not exposed in this session)
- **Module / feature:** FR10 voice diary, then Google Drive backup
- **Specification given to the AI:** `docs/codex-brief-fr10.md`, written by Claude Code at Saged's request. The file was later removed from the working tree; it is kept in Git history in commit `273972d`.

### Prompts (verbatim, in order)

1. "Please read C:\Users\saged\Projects\MediFamily_codex\docs\codex-brief-fr10.md and carry out the two tasks in it (FR10 voice diary, then Google Drive backup). Work only in C:\Users\saged\Projects\MediFamily_codex on branch feature/saged-voice-drive, commit locally, and do not push. Claude Code wrote the brief at my request."

The prompt pointed to `docs/codex-brief-fr10.md`; Codex read that file as the detailed instructions.

### Output

- Voice note model/validation, recording state controller and tests, Expo audio adapter, demo and Supabase repositories, viewmodel, screen and route.
- One voice note button on saved symptom entries, SDK 57 audio/filesystem dependencies, microphone config, and a new private-storage migration. Existing migrations were not edited.
- Setup and manual validation notes in `docs/fr10-voice-drive-setup.md`.
- Drive JSON export model, separate native sign-in and HTTP upload repositories with tests, backup viewmodel/screen/route, a history button, optional client ID variables and conditional iOS config plugin.

### Choices the AI made that the specification did not settle

- Native Android/iOS recording only; web displays an availability message.
- Maximum audio size is 5 MiB; unfinished recordings are discarded on navigation/backgrounding.
- One fixed private storage object per symptom, with five-minute signed playback URLs.
- Drive backup exports all diary text as JSON, including body areas; audio is excluded. Each action creates a new file, with a 5 MiB multipart limit. There is no restore/import.
- Google sign-in requires a native development build. Only `drive.file` is requested as an additional API scope; the native SDK also uses basic identity scopes. Client IDs come from environment variables, with no client secrets. The Calendar code and app authentication were not edited.

### Checks the AI ran

- First `npx jest --runInBand`: 92 tests passed (73 existing, 19 new).
- Final task 1 checks: `npx jest --runInBand` passed 92 tests in 13 suites; `npx tsc --noEmit` and `npx expo lint` both exited 0.
- Initial TypeScript/lint checks found test imports, nullability and React compiler lint issues; these were corrected before committing.
- Final task 2 checks: `npx jest --runInBand` passed 115 tests in 16 suites (23 new Drive tests); `npx tsc --noEmit` and `npx expo lint` both exited 0.
- The initial native sign-in test mock interfered with the Expo Jest setup; the sign-in SDK loader was made injectable and the tests now mock only the required SDK/native availability behavior. A test-edit syntax error was corrected. No production Jest configuration was changed.
- `npx expo config --type public --json` exited 0 without Google configuration. A separate config assertion passed with a synthetic iOS client ID, checking the derived URL scheme and preservation of the audio config.
- `npx expo export --platform web --output-dir .expo/fr10-web-check` exited 0 and exported 60 routes, including voice diary and Drive backup. Output reported terminal-color warnings and the existing expo-notifications web support notice. This was a compilation/static export check, not a visual browser test.

### Not checked

- Real microphone/playback, physical devices, native builds, local persistence on a phone.
- SQL migration execution and live Supabase storage/RLS. No database or Google accounts/projects were created or changed.
- Live Google OAuth/consent, physical-device sign-in, real Drive upload, and Calendar coexistence. These need the teammate's OAuth clients and a configured native build.

### Critical analysis (to be written by Saged)

### Rationale (to be written by Saged)

## Entry 4: database test and voice diary fixes

- **Date:** 7 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5
- **Module / feature:** FR10: SQL migration testing; review of the Codex voice diary and Drive backup

### Prompts (verbatim, in order)

1. "cant we do something while codex finishes"
2. "Yes, test them" (answering the AI's offer to test the migrations in a throwaway Postgres)
3. "go"

### Output

- The AI's review of Codex's voice diary found: deleting a symptom left its recording behind, and
  "Delete voice note" asked no confirmation. Both fixed (`deleteSymptom.ts` + test, `ConfirmDialog`).
- `supabase/tests/symptoms-local-stubs.sql` and `symptoms-access-test.sql`.

### Checks the AI ran

- All four migrations applied in order to an empty Postgres 17 (Docker) with minimal stand-ins for Supabase.
- 24 of 24 access-rule checks passed (owner, family member, stranger, signed-out, versions, constraints).

### Not checked

- A real Supabase project (its Storage service and auth are only imitated), a phone, Google sign-in and upload.
- Deleting a whole family profile still leaves its recordings in storage.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 5: full retest

- **Date:** 7 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5

### Prompts (verbatim)

1. "test again to  make sure'"

### Output

- `expo-doctor` showed `expo-asset` missing (needed by `expo-audio`); added with `npx expo install expo-asset`.

### Checks the AI ran

- 118 tests, `tsc` and lint passed; Android bundle exported; database test 24 of 24.
- Browser (demo data): add with validation, search, severity filter, analytics, body map, area, report, voice and Drive screens, delete.
- `expo-doctor`: 20 of 21; eight packages are a patch version behind (project-wide).

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 6: migration file names

- **Date:** 8 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5

### Prompts (verbatim)

1. "Rename in your branch: 20261207000000_symptoms.sql → 20261208130000_symptoms.sql, and 20261207000100_symptom_voice.sql → 20261208130100_symptom_voice.sql (it clashes with Mohab's appointments migration). Don't change the content."

### Output

- Both files renamed with the SQL unchanged; the two places that name them (a code comment and the setup note) updated.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 7: voice note access and upload race

- **Date:** 8 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5

### Prompts (verbatim)

1. "If we keep it, it needs: the app deletes the audio when a symptom is deleted; profile deletion also removes symptom-voice files (I'd extend delete-profile, which needs Mohab's OK); short-lived download links or download through an Edge Function like Mohab's documents, so removed members can't keep using an old link; and an upload racing a delete must not leave a file behind."
2. "Yes, fix them"

### Output

- Playback downloads the audio to the cache with the signed-in user's token (no signed link) and deletes the copy when leaving the screen.
- New migration `20261208130200_symptom_voice_uploads.sql`: entries are closed to uploads before deletion, and a trigger on `storage.objects` refuses a late upload.
- Tests for both. Profile deletion was not changed (not my module).

### Checks the AI ran

- 121 tests, `tsc`, ESLint and an Android bundle export passed.
- Throwaway Postgres: 34 of 34 access checks; an upload finishing during closing or deletion waited and was refused.
- Not run on a phone or on real Supabase.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:

## Entry 8: audit

- **Date:** 8 December 2026
- **Tool / model:** Claude Code (Anthropic), Claude Sonnet 5.5

### Prompts (verbatim)

1. "ok now audit and check and test everything"

### Output

- Found: with only the symptoms migration applied (the team test project), deleting a symptom failed because the voice function and bucket do not exist. Fixed, with two tests.
- The local database test now allows one stored object per name, as real Storage does.

### Checks the AI ran

- See the commit; not run on a phone.

### Critical analysis (to be written by Saged)

What I changed and why, and how I verified it:

### Rationale (to be written by Saged)

Why I used AI for this part:
