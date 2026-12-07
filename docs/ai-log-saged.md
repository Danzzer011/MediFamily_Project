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
- **Specification given to the AI:** `docs/codex-brief-fr10.md`, written by Claude Code at Saged's request and included in the voice diary commit.

### Prompts (verbatim, in order)

1. "Please read C:\Users\saged\Projects\MediFamily_codex\docs\codex-brief-fr10.md and carry out the two tasks in it (FR10 voice diary, then Google Drive backup). Work only in C:\Users\saged\Projects\MediFamily_codex on branch feature/saged-voice-drive, commit locally, and do not push. Claude Code wrote the brief at my request."

The prompt pointed to `docs/codex-brief-fr10.md`; Codex read that file as the detailed instructions.

### Output

- Voice note model/validation, recording state controller and tests, Expo audio adapter, demo and Supabase repositories, viewmodel, screen and route.
- One voice note button on saved symptom entries, SDK 57 audio/filesystem dependencies, microphone config, and a new private-storage migration. Existing migrations were not edited.
- Setup and manual validation notes in `docs/fr10-voice-drive-setup.md`.

### Choices the AI made that the specification did not settle

- Native Android/iOS recording only; web displays an availability message.
- Maximum audio size is 5 MiB; unfinished recordings are discarded on navigation/backgrounding.
- One fixed private storage object per symptom, with five-minute signed playback URLs.

### Checks the AI ran

- First `npx jest --runInBand`: 92 tests passed (73 existing, 19 new).
- Final task 1 checks: `npx jest --runInBand` passed 92 tests in 13 suites; `npx tsc --noEmit` and `npx expo lint` both exited 0.
- Initial TypeScript/lint checks found test imports, nullability and React compiler lint issues; these were corrected before committing.

### Not checked

- Real microphone/playback, physical devices, native builds, local persistence on a phone.
- SQL migration execution and live Supabase storage/RLS. No database or Google accounts/projects were created or changed.

### Critical analysis (to be written by Saged)

### Rationale (to be written by Saged)
