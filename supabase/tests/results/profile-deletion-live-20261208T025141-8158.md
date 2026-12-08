# Profile deletion step 2 – live results (run 20261208T025141-8158)

Test project, synthetic accounts and files only. Manual check still needed: Storage outage -> 503, then the same request -> 200.

| # | Who | Action | Expected | Actual | Result |
|---|---|---|---|---|---|
| L1 | none | no token | 401 auth | 401 auth | PASS |
| L2 | A | bad body (no version) | 400 validation | 400 validation | PASS |
| L3 | B (member) | delete P | 403 not_allowed | 403 not_allowed | PASS |
| L4 | D (outsider) | delete P | 404 not_found | 404 not_found | PASS |
| L5 | A | delete P with another version | 409 stale_record | 409 stale_record | PASS |
| L6 | A, B | P still visible after the refusals | both see P | A 1, B 1 | PASS |
| L7 | A (creator) | delete P (2 documents + 1 upload without a row) | 200 deleted | 200 deleted | PASS |
| L8 | A, B | P, its documents and B's membership are gone | nothing visible | 0/0/0/0 | PASS |
| L9 | A | upload again to a deleted file name | refused | refused | PASS |
| L10 | A | upload a new name into the deleted profile folder | refused | refused | PASS |
| L11 | A | the same request again | 404 not_found (already deleted) | 404 not_found | PASS |
| L12 | A | delete Q (no files) | 200 deleted | 200 deleted | PASS |
| L13 | A, B | after the interruption: R hidden (also after an app restart: new sign-in) | neither sees R | A 0, B 0 | PASS |
| L14 | A (creator) | list my unfinished deletions | R, with the version A confirmed | 1 row(s), same version | PASS |
| L15 | B (member), D | list my unfinished deletions | empty for both | B 0, D 0 | PASS |
| L16 | A, B | upload a new file into R while the deletion is pending | refused for both | A refused, B refused | PASS |
| L17 | B (member) | finish R with the same version | 404 not_found (a pending profile is hidden from everyone but its creator) | 404 not_found | PASS |
| L18 | A | finish R with another version | 409 stale_record | 409 stale_record | PASS |
| L19 | A | "Finish deleting": the same request with the version from L14 | 200 deleted | 200 deleted | PASS |
| L20 | A | after recovery: list empty, R and its documents gone | nothing left | list 0, documents 0 | PASS |
| L21 | A | upload again to R's deleted file names | refused | refused, refused | PASS |
| L22 | A | control profile S after all other deletions | S and its document unchanged | profile 1 same version, documents 1 | PASS |
| L23 | A | a new upload into a live profile still works, then delete S | upload accepted; 200 deleted | 200 deleted | PASS |

23/23 passed.
