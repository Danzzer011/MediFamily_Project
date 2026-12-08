# Local database checks: prescriptions DRAFT (PGlite emulation, NOT Supabase)

Run: 2026-12-08T11:45:58.314Z - PostgreSQL 17.5 on aarch64-unknown-linux-gnu
Applied: Daniel 20261202000000 + 20261202000100, medications 20261208120000, a STAND-IN medical_documents table (data-plan shape, unique (id, profile_id), deletion_pending, read policy hides pending rows), supabase/drafts/prescriptions.draft.sql.
Document deletion is stood in for by: mark deletion_pending, then delete the row (as the server). Mohab's real workflow must be re-tested together.

| # | Who | Action | Expected | Actual | Result |
|---|---|---|---|---|---|
| 1 | A creator | create prescription with 2 medicines, a schedule link and an attachment | ok | ok | PASS |
| 2 | database | new prescription starts at version 1 | 1 | 1 | PASS |
| 3 | database | medicine rows saved in order | Synthetic Med P,Synthetic Cream | Synthetic Med P,Synthetic Cream | PASS |
| 4 | B member | edit with current version 1 | ok | ok | PASS |
| 5 | database | edit raises version by exactly 1 | 2 | 2 | PASS |
| 6 | A creator | edit with old version 1 | stale_record | stale_record | PASS |
| 7 | database | stale edit did not overwrite | Dr. Synthetic | Dr. Synthetic | PASS |
| 8a | A creator | replace the attachment through save_prescription | ok | ok | PASS |
| 8b | database | new attachment stored, version 3 | 77cc01ea-1b8e-466c-a3de-43eacdfc6622/3 | 77cc01ea-1b8e-466c-a3de-43eacdfc6622/3 | PASS |
| 8c | A creator | remove the attachment through save_prescription | ok | ok | PASS |
| 8d | database | link removed (document itself kept), version 4 | null/4/1 | null/4/1 | PASS |
| 8e | A creator | attach the original document again | ok | ok | PASS |
| 8 | schema | check 1: composite FK (attachment_document_id, profile_id) -> medical_documents(id, profile_id) | true | true | PASS |
| 9 | A creator | check 1: attach another profile's document (through the function) | validation | validation | PASS |
| 10 | database (superuser) | check 1: even a direct write cannot link another profile's document | fk_violation | fk_violation | PASS |
| 11 | schema | check 2: ON DELETE SET NULL (attachment_document_id) only | true | true | PASS |
| 12 | A creator | check 4: attach a document pending deletion | validation | validation | PASS |
| 13 | database | check 4: rejected save changed nothing (same version, old attachment kept) | true | true | PASS |
| 14 | A creator | while the document is pending deletion, the prescription is still readable | 1 | 1 | PASS |
| 15 | database | check 2: link cleared, profile_id kept | true | true | PASS |
| 16 | database | check 3: version increased by exactly 1 when the document was deleted | 6 | 6 | PASS |
| 17 | database | check 5: doctor, speciality and visit date unchanged | true | true | PASS |
| 18 | database | check 5: medicine rows unchanged (names, instructions, links, order) | true | true | PASS |
| 19 | database | check 5: linked medication schedule still exists | 1 | 1 | PASS |
| 20 | B member | a form opened before the document deletion cannot restore the link | stale_record | stale_record | PASS |
| 21 | A creator | delete the linked medication | ok | ok | PASS |
| 22 | database | written medicine kept, only its link cleared | Synthetic Med P|Twice daily|null | Synthetic Med P/Twice daily/null | PASS |
| 23 | database | prescription version raised once when the link was cleared | 7 | 7 | PASS |
| 24 | B member | link a written medicine to a schedule | ok | ok | PASS |
| 25 | database | linking raises the version by exactly 1 | 8 | 8 | PASS |
| 26 | A creator | link to another profile's medication | validation | validation | PASS |
| 27 | C pending invitee | reads prescriptions | 0 | 0 | PASS |
| 28 | D outsider | reads P's prescriptions | 0 | 0 | PASS |
| 29 | D outsider | create a prescription in P | not_found | not_found | PASS |
| 30 | A creator | direct INSERT into prescriptions | denied | denied | PASS |
| 31 | A creator | direct UPDATE of prescriptions | denied | denied | PASS |
| 32 | A creator | direct DELETE of prescription medicines | denied | denied | PASS |
| 33 | A creator | create with one valid and one cross-profile medicine | validation | validation | PASS |
| 34 | database | nothing half-saved | 1 | 1 | PASS |
| 35 | A creator | delete with an old version | stale_record | stale_record | PASS |
| 36 | A creator | delete with the current version | ok | ok | PASS |
| 37 | database | medicine rows removed; linked schedule and document kept | 0/1/1 | 0/1/1 | PASS |

**42/42 passed.**