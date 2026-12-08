# Profile deletion end to end, run 20261208T172314-7fe3 (test project)

Deployed delete-profile Edge Function, publishable key only, new synthetic accounts and rows only. Both deletion flags unchanged.
P: medication with stock, prescription with 2 medicines (one linked) and an attached PDF, appointment, weight, symptom, member B.
U: control profile of the same creator with a medication and a PDF.

| # | Who | Action | Expected | Result | Actual |
|---|---|---|---|---|---|
| E0 | A creator, B member | P has every kind of record; A and B can read them; both download the PDF | every table >= 1 for A and B; A and B download the PDF | PASS | A: family_profiles 1, medications 1, prescriptions 1, prescription_medicines 2, medical_documents 1, appointments 1, health_measurements 1, symptoms 1, profile_members 1, profile_invitations 1; B sees all: true; A and B PDF: true |
| E1 | B member | delete P with delete-profile | 403 not_allowed; P unchanged | PASS | 403 not_allowed; unchanged: true |
| E2 | D outsider | delete P with delete-profile | 404 not_found; P unchanged | PASS | 404 not_found; unchanged: true |
| E3 | A creator | delete P with delete-profile | 200 deleted | PASS | 200 deleted |
| E4 | A creator | records of P after deletion | 0 in every table | PASS | family_profiles 0, medications 0, prescriptions 0, prescription_medicines 0, medical_documents 0, appointments 0, health_measurements 0, symptoms 0, profile_members 0, profile_invitations 0 |
| E5 | B former member | P, its records and the PDF after deletion | 0 rows everywhere; PDF not downloadable; P not in B's list | PASS | family_profiles 0, medications 0, prescriptions 0, prescription_medicines 0, medical_documents 0, appointments 0, health_measurements 0, symptoms 0, profile_members 0, profile_invitations 0; PDF not downloadable; B's profiles 0 |
| E6 | A creator | the attached PDF after deletion | not downloadable (physical removal: operator SQL check) | PASS | PDF not downloadable |
| E7 | A creator | control profile U and its PDF | unchanged: U, 1 medication, 1 document, PDF downloadable | PASS | profile 1, medications 1, documents 1; PDF downloadable |
| E8 | A creator | the same deletion again | 404 not_found (already deleted) | PASS | 404 not_found |

Totals: PASS 9, FAIL 0

## Operator checks (SQL Editor, read only)

| Check | Result |
|---|---|
| Rows left for P in family_profiles, medications, prescriptions, prescription_medicines, medical_documents, appointments, health_measurements, symptoms, profile_members, profile_invitations | PASS: 0 in all 10 |
| Storage objects left in P's folder (all buckets), so the PDF is physically removed | PASS: 0 |
| Prescription medicines still linked to P's medication | PASS: 0 |
| Snapshot of all non-synthetic data before and after (profiles, pending profiles, members, invitations, documents, Storage objects in all buckets, appointments, measurements, medications, prescriptions, medicines, symptoms, buckets) | PASS: every row identical |
| Expected differences only | auth users +6, retired file names +2, profiles +2 (the control profiles), from the two runs below |

## Runs

Run 1 (17:21) used a direct Storage download to check the PDF. Clients are refused that path by design (files are served
only by download-document), so its 2 PDF checks failed in the test script, not in the app. Its deletion checks passed
(B 403, D 404, A 200, 0 rows for A and B, repeat 404), and the same operator checks found 0 rows and 0 Storage objects for its P.
Run 2 (this file) checks the PDF through download-document: readable by A and B before, not readable after, control PDF still readable.
