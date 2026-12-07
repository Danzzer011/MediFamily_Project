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
