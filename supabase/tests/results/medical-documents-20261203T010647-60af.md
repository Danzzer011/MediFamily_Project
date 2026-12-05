# Medical documents integration test results - run 20261203T010647-60af

Accounts: A creator, B accepted member (revoked in 39), C pending invitee, D outsider, plus an anonymous client. Synthetic data only.

**39 passed, 1 failed, 0 blocked, 2 not applicable.**

| # | Who | Action | Expected | Result | Actual |
|---|---|---|---|---|---|
| 1 | A | upload image/jpeg into P | success | PASS | 7f7e922c-89d6-497c-9edd-52f4b476bb7e/zLcS1plI-8wI/scan.jpg |
| 2 | B | upload image/png into P | success | PASS | image/png |
| 3 | B | upload image/heic into P | success | PASS | image/heic |
| 4 | B | upload image/webp into P | success | PASS | image/webp |
| 5 | B | upload application/pdf into P | success | PASS | application/pdf |
| 6 | A | upload image/gif | rejected by the bucket | PASS | InvalidMimeType mime type image/gif is not supported |
| 7 | A | upload text/plain | rejected by the bucket | PASS | InvalidMimeType mime type text/plain is not supported |
| 8 | A | upload image/heif | rejected by the bucket | PASS | InvalidMimeType mime type image/heif is not supported |
| 9 | A | upload image/jpg | rejected by the bucket | PASS | InvalidMimeType mime type image/jpg is not supported |
| 10 | A | upload exactly 10,485,760 bytes | success | PASS | 10485760 bytes |
| 11 | A | upload 10,485,761 bytes | rejected (size limit) | PASS | EntityTooLarge The object exceeded the maximum allowed size |
| 12 | A | upload the same path again / upsert | both refused (no overwrite) | PASS | again: KeyAlreadyExists The resource already exists; upsert: AccessDenied new row violates row-level security policy |
| 13 | A | malformed paths (missing folder, extra folder, short upload id, bad uuid, "..") | all refused | PASS | 1:refused 2:refused 3:refused 4:refused 5:refused |
| 14 | C | pending invitee uploads into P | refused | PASS | AccessDenied new row violates row-level security policy |
| 15 | D | outsider uploads into P | refused | PASS | AccessDenied new row violates row-level security policy |
| 16 | anon | anonymous upload into P | refused | PASS | AccessDenied new row violates row-level security policy |
| 17 | B | member uploads into Q (no access to Q) | refused | PASS | AccessDenied new row violates row-level security policy |
| 18 | A | insert row for the uploaded file | row version 1, server-set fields | PASS | version 1 |
| 19 | A | insert row for a path that was never uploaded | 'validation:The file was not uploaded…' | PASS | P0001 validation:The file was not uploaded. Try again. |
| 20 | A | insert row whose mime_type differs from the upload | 'validation:…does not match…' | PASS | P0001 validation:The uploaded file type does not match the document. |
| 21 | A | register a real upload under Q as a document of P | refused (check constraint 23514) | PASS | 23514 new row for relation "medical_documents" violates check constraint "medical_documents_storage_path_check" |
| 22 | B | member claims A's uploaded file (orphan) as a row | 'not_allowed' (owner check) | PASS | P0001 not_allowed |
| 23 | A | insert sending id / version / deletion_pending | permission denied (column grant) | PASS | 42501 permission denied for table medical_documents |
| 24 | A,B / C,D,anon | select the row | A,B see it; C,D,anon see nothing | PASS | {"A":1,"B":1,"C":0,"D":0,"anon":0} |
| 25 | A,B / C,D | download the file | A,B allowed; C,D refused | PASS | {"A":true,"B":true,"C":false,"D":false} |
| 26 | B | signed URL valid for 60 s | created; fetch works | PASS | HTTP 200 |
| 27 | A | public URL is not served | not 200 | PASS | HTTP 400 |
| 28 | A | direct UPDATE and DELETE on medical_documents | refused, row unchanged | PASS | update: 42501 permission denied for table medical_documents; delete: 42501 permission denied for table medical_documents; row v1 |
| 29 | A | Storage remove() of a file with a document row | refused, file still there | PASS | remove: returned 0 item(s); still downloadable: true |
| 30 | B | update_document_details with the current version | version 2; file columns unchanged | PASS | version 2, title "Renamed synthetic scan" |
| 31 | A | update with the outdated version 1 | 'stale_record' | PASS | P0001 stale_record |
| 32 | A | update with version null / 0 / -1 | 'validation:…' for all | PASS | P0001 validation:A valid record version is required. Reload and try again. / P0001 validation:A valid record version is required. Reload and try again. / P0001 validation:A valid record version is required. Reload and try again. |
| 33 | A | update with a future version 99 | 'stale_record' | PASS | P0001 stale_record |
| 34 | A | update an unknown document id | 'not_found' | PASS | P0001 not_found |
| 35 | C / D | pending invitee and outsider update the document | 'not_found' (existence not revealed) | PASS | C: P0001 not_found; D: P0001 not_found |
| 36 | anon | anonymous calls update_document_details | refused (no execute) | PASS | 42501 permission denied for function update_document_details |
| 37 | A | empty title / 101-character title / bad category / null date | 'validation:…' for all | PASS | P0001 validation:Enter a title. / P0001 validation:Use at most 100 characters. / P0001 validation:Choose a category. / P0001 validation:Enter the date. |
| 38 | A,B | two concurrent updates with the same version | one succeeds, one stale_record | PASS | A: v3; B: P0001 stale_record |
| 39 | B | after revoke_member(P, B): select, download, upload, update | nothing visible; all refused | FAIL | rows 0; download ALLOWED; upload refused; update P0001 not_found |
| 40 | A | after request_profile_deletion(P): select, download, upload, insert, update | nothing visible; refused; not_found | PASS | rows 0; download refused; upload refused; insert P0001 not_found; update P0001 not_found |
| 41 | - | protected columns kept silently by tg_protect_columns | unchanged values | N/A | clients cannot UPDATE the table; covered by the SQL checks file (admin, synthetic temp data) and by test 30 |
| 42 | - | concurrent profile deletion vs document insert (lock order) | insert refused or deletion waits | N/A | needs two transactions held open at the same time; run as a manual SQL Editor check (see the Task 11A notes) |
