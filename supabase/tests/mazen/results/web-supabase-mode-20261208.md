# Runbook step 5: web check in Supabase mode (8 Dec), Mazen's branch at 815f9b6

Run with `npx expo start --web` from a clean worktree of 815f9b6 (`npm ci`, SDK 57 unchanged), `EXPO_PUBLIC_DATA_SOURCE=supabase`,
publishable key only. Both deletion flags were unset. Two new synthetic accounts (A creator, B member) and one synthetic profile.

| Check | Result |
|---|---|
| Medications: add one with two reminder times (08:00, 20:00) | PASS |
| Medications: edit the dosage, reload the page | PASS: the edit is still there |
| Medications: log out and log back in | PASS: the medication and edit are still there |
| Stock: 5 tablets, alert at 7 | PASS: "Refill needed", still there after reload |
| Prescriptions: add one with a medicine linked to the medication and a synthetic PDF | PASS: saved, the schedule is linked, and the PDF was added to Medical documents |
| Prescriptions: open the attachment | PASS: "Open in Medical documents", then "View PDF" shows the PDF inline (the bytes start with `%PDF`) |
| Prescriptions: reload | PASS: still listed with the medicine and the attachment |
| Sharing: invite B, B accepts | PASS: B sees the same medication, stock and prescription |
| Sharing: A removes B's access | PASS: B then gets 0 rows for the profile, medications, prescriptions, medicines and documents |

Note on the PDF pick: the browser pane can't use the system file dialog, so the test passed a small synthetic PDF straight
to the web picker's file input. Everything from there on was the app's own code (upload, document row, link).

## One UI finding (not a blocker)

In Supabase mode these screens still show "Demo data — changes are not saved to the cloud…", even though the data is saved
to Supabase (confirmed by reload, log out/in and the second account):
MedicationListScreen, MedicationFormScreen, StockScreen, StockFormScreen, PrescriptionListScreen,
PrescriptionFormScreen, PrescriptionDetailsScreen (Mazen), and AppointmentsScreen, MeasurementsScreen (Mohab).
Cause: they render `<DemoDataNotice />` without `dataSource={DATA_SOURCE}`, so it defaults to `'demo'`. The other screens pass it.
Fix: pass `dataSource={DATA_SOURCE}` the same way the other screens do.
