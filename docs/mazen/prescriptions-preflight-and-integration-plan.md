# Prescriptions × medical documents: preflight and integration plan

Status (8 Dec 2026): the design and the 42/42 local results were accepted by Mohab. His handoff (`Mazen_Handoff.zip`: 3 migrations, the `delete-document` Edge Function, contracts) was reviewed, and the draft was re-tested on his **real** migrations: 43/43 locally. Nothing has been deployed. Document deletion stays disabled for general use until §3 passes on MediFamily-test.

### Preflight results so far (local, from Mohab's real files)

| # | Result |
|---|---|
| P1 | **Fixed:** the medications migration was renamed from `20261203120000` to `20261208120000`, because it sat between Mohab's already-applied `20261203000100` and `20261206000100`. Order: Daniel `20261202000000`, `20261202000100` → Mohab `20261202120500`, `20261203000100`, `20261206000100` → medications `20261208120000` → prescriptions `20261208120100` (planned). |
| P2 | PASS: `medical_documents_id_profile_key unique (id, profile_id)` |
| P3 | PASS: `deletion_pending boolean not null default false` |
| P4 | PASS: the read policy requires `not deletion_pending` |
| P5 | PASS: `finish_document_deletion` deletes the row after the object is gone; the local run with his real flow returned `deleted`, the link became NULL and the version went up by 1 |
| P6 | PASS: `begin_document_deletion` / `finish_document_deletion` lock the profile, then the document, the same order as `save_prescription` |
| P7 | PASS: `tg_protect_columns()` on prescriptions without `attachment_document_id` |
| P8 | Draft unchanged; re-run on the real files: **43/43** (`supabase/tests/mazen/results/prescriptions-draft-on-mohab-migrations-20261208.md`). **Extra check:** applying Mohab's deletion migration after the draft lets **his own guard** validate the foreign key: accepted (a broken foreign key is rejected), see `check-mohab-guard.mjs`. |
| P9, P10 | Done (Daniel approved the migrations; his FK safety check is now at the end of both; rollback note written) |

## 1. Inputs still needed

| From | What | Why |
|---|---|---|
| Mohab | His `medical_documents` migration file(s), exactly as applied to MediFamily-test | check column names, constraints, policies and the timestamp order |
| Mohab | The deletion Edge Function's name, request body and response, and which account it may be called as | the integration test must delete through it, not with SQL |
| Mohab | How a test document is created on the test project (upload path, or `documentRepository.create`) | to create synthetic attachments |
| Mazen | Approval to apply `20261208120000_medications_and_stock.sql` and the prescriptions migration to MediFamily-test | first deployment of this module |
| Mazen | `.env.local` in `MediFamily_Project-supabase` (URL + publishable key only, never shared in chat) | to run the test with real accounts |

## 2. Preflight review (together, before deploying)

| # | Check | Pass when |
|---|---|---|
| P1 | Migration order | Daniel `20261202000000`, `20261202000100` → medications `20261208120000` → Mohab's document migration(s) → prescriptions (new timestamp, after Mohab's). No two files share a timestamp. |
| P2 | `medical_documents` key | `unique (id, profile_id)` exists (target of the composite FK) |
| P3 | `deletion_pending` | `boolean not null default false` |
| P4 | Read policy | Rows with `deletion_pending = true` are hidden from `authenticated` (the prescription page then shows "attached document was deleted") |
| P5 | Deletion order | The Edge Function marks the row pending (under the profile lock), removes the file, then **deletes the row**, so the FK `ON DELETE SET NULL (attachment_document_id)` fires |
| P6 | Lock order | Both modules lock the profile row first (`lock_profile_for_change`), then their own rows: no deadlock between `save_prescription` and the deletion |
| P7 | Protect columns | `prescriptions_20_protect_columns` uses `tg_protect_columns()` with **no** `attachment_document_id` argument |
| P8 | Draft → migration | The draft is renamed to `supabase/migrations/<timestamp>_prescriptions.sql`, with **no content change** except the header, and re-run locally against Mohab's real migration file instead of the stand-in |
| P9 | Medication migration | The medications migration is reviewed by Daniel (triggers, RPC pattern, error tokens) |
| P10 | Rollback note | The order of `drop` statements is written down in case the test project must be reset (only with team agreement) |

## 3. Real integration test on MediFamily-test (after deployment)

Synthetic accounts: A creator, B accepted member, C pending invitee, D outsider. Publishable key only, with the same pattern as Daniel's `run-integration-tests.mjs`. Documents are created and deleted **only through Mohab's existing code and Edge Function**.

| # | Check (Mohab's list) | Steps | Expected |
|---|---|---|---|
| I1 | Same-profile attachment validation | A saves a prescription in P with a document of profile Q | `validation`; nothing saved |
| I2 | Deletion-pending rejected | Mark a document pending (first step of the Edge Function, or its test hook), then A attaches it | `validation`; prescription unchanged |
| I3 | Secure deletion through the Edge Function | A attaches document X to prescription R (version v), then deletes X through the Edge Function | the function reports success; the file and the row are gone |
| I4 | Attachment becomes NULL | read R | `attachment_document_id = null` |
| I5 | Version +1 exactly once | read R | `version = v + 1` |
| I6 | Prescription, profile, medicines intact | read R, its medicine rows, profile P and the linked medication | doctor, speciality, date, medicines (names, instructions, links, order) and the medication unchanged; P unchanged |
| I7 | Stale update rejected | B saves R with version v (opened before the deletion) | `stale_record`; the link is not restored |
| I8 | Access (extra) | C and D read R; D calls `save_prescription` for P | 0 rows; `not_found` |

Results go to `supabase/tests/mazen/results/integration-<date>.md`. A check counts as passed only after it has actually run on the test project.

## 4. Until then

- Medications and stock: ready to deploy after approval (local 50/50).
- Prescriptions in the app's `supabase` mode keep showing "not connected yet" (no demo/real mixing).
- The prescription Supabase adapter is written after deployment, on top of Mohab's Supabase `documentRepository` (no second upload, download or delete path).
