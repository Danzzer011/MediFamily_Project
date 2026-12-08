# Local database checks: medications migration (PGlite emulation, NOT Supabase)

Run: 2026-12-08T12:22:03.733Z - PostgreSQL 17.5 on aarch64-unknown-linux-gnu
Migrations: Daniel 20261202000000 + 20261202000100, Mazen 20261208120000.
Stand-ins: auth.users, auth.uid() from a request setting, roles anon/authenticated with Supabase-like default grants.

| # | Who | Action | Expected | Actual | Result |
|---|---|---|---|---|---|
| 1 | A creator | insert medication (app sends version 9, untrimmed text, unsorted times) | ok | ok | PASS |
| 2 | database | version starts at 1 (app value ignored) | true | true | PASS |
| 3 | database | name/dosage trimmed, reminder times sorted | true | true | PASS |
| 4 | database | stock starts as not recorded (all null, not 0) | true | true | PASS |
| 5 | A creator | read the saved medication back | 1 | 1 | PASS |
| 6 | B member | insert medication | ok | ok | PASS |
| 7 | B member | reads both medications of the shared profile | 2 | 2 | PASS |
| 8 | C pending invitee | reads medications | 0 | 0 | PASS |
| 9 | C pending invitee | insert medication | denied | denied | PASS |
| 10 | D outsider | reads any medication | 0 | 0 | PASS |
| 11 | D outsider | insert medication | denied | denied | PASS |
| 12 | D outsider | update_medication | not_found | not_found | PASS |
| 13 | D outsider | update_medication_stock | not_found | not_found | PASS |
| 14 | D outsider | delete_medication | not_found | not_found | PASS |
| 15 | E revoked member | reads medications | 0 | 0 | PASS |
| 16 | E revoked member | update_medication_stock | not_found | not_found | PASS |
| 17 | anon | reads medications | denied | denied | PASS |
| 18 | anon | calls update_medication | denied | denied | PASS |
| 19 | A creator | direct UPDATE on medications | denied | denied | PASS |
| 20 | A creator | direct DELETE on medications | denied | denied | PASS |
| 21 | A creator | call internal lock_medication_for_change | denied | denied | PASS |
| 22 | A creator | update_medication with current version 1 | ok | ok | PASS |
| 23 | database | version raised to 2 by the server | 2 | 2 | PASS |
| 24 | B member | update_medication with old version 1 | stale_record | stale_record | PASS |
| 25 | database | stale edit did not overwrite | Synthetic Med A XR | Synthetic Med A XR | PASS |
| 26 | B member | update_medication_stock with old version | stale_record | stale_record | PASS |
| 27 | B member | record stock 12.5 tablets, threshold 14 | ok | ok | PASS |
| 28 | database | stock saved (unit trimmed), version 3 | true | true | PASS |
| 29 | A creator | update_medication_stock negative quantity | validation | validation | PASS |
| 30 | A creator | update_medication_stock only quantity (unit and threshold blank) | validation | validation | PASS |
| 31 | A creator | update_medication_stock 3 decimals | validation | validation | PASS |
| 32 | A creator | update_medication_stock half a capsule | validation | validation | PASS |
| 33 | A creator | update_medication_stock above 100000 | validation | validation | PASS |
| 34 | A creator | clear stock (all null = not recorded) | ok | ok | PASS |
| 35 | database | cleared stock is null, not 0 | true | true | PASS |
| 36 | A creator | update_medication with duplicate times | validation | validation | PASS |
| 37 | A creator | update_medication with end before start | validation | validation | PASS |
| 38 | A creator | update_medication with blank name | validation | validation | PASS |
| 39 | A creator | update_medication with version 0 | validation | validation | PASS |
| 40 | A creator | direct INSERT with duplicate times (table check) | check_violation | check_violation | PASS |
| 41 | A creator | direct INSERT with seconds in a time (table check) | check_violation | check_violation | PASS |
| 42 | A creator | direct INSERT with quantity but no unit/threshold (table check) | check_violation | check_violation | PASS |
| 43 | B member | delete_medication with wrong version | stale_record | stale_record | PASS |
| 44 | B member | delete_medication with current version | ok | ok | PASS |
| 45 | A creator | delete the same medication again | stale_record | stale_record | PASS |
| 46 | A creator | update a medication deleted by someone else | stale_record | stale_record | PASS |
| 47 | D outsider | update A's medication through D's own profile id | stale_record | stale_record | PASS |
| 48 | A creator | request profile deletion (step 1) | ok | ok | PASS |
| 49 | B member | reads medications of a profile pending deletion | 0 | 0 | PASS |
| 50 | A creator | update stock of a profile pending deletion | not_found | not_found | PASS |

**50/50 passed.**