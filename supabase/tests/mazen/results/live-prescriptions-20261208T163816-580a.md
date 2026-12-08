# Live prescription/document checks, run 20261208T163816-580a (MediFamily-test)

Synthetic accounts, profiles and files only; publishable key only. Paths, tokens and e-mails are not recorded.
I3-I6 together are Mohab's D17 (prescription link cleared, version bumped once, prescription kept).

| # | Who | Action | Expected | Result | Actual |
|---|---|---|---|---|---|
| I1 | A creator | save a prescription in P with a document of profile Q | validation; nothing saved | PASS | validation:The attached document no longer exists. Choose the attachment again.; prescriptions in P: 0 |
| I2 | A creator | attach the deletion-pending document Z to a new prescription and to R | validation; nothing saved; R unchanged | PASS | new: validation:This document is being deleted and cannot be attached. Choose another file.; update: validation:This document is being deleted and cannot be attached. Choose another file.; R version 2; prescriptions in P: 1 |
| I3 | A creator | delete the attached document X through the delete-document Edge Function | 200 deleted; X row gone | PASS | HTTP 200 deleted; row visible: false |
| I4 | A creator | read R after the deletion | attachment_document_id = null | PASS | before linked: true; after: null |
| I5 | A creator | version of R | version = v + 1 exactly once (v = 1) | PASS | version 2 |
| I6 | A creator | R, its medicines, profile P and medication M are intact | all unchanged except the link and version | PASS | prescription true; medication true; profile true |
| I7 | B member | save R with the version loaded before the deletion (still linked to X) | stale_record; the link is not restored | PASS | stale_record; link null; version 2 |
| I8 | C pending, D outsider | read R; D saves a prescription in P | 0 rows; not_found | PASS | C sees false; D sees false; D save not_found |

Totals: PASS 8, FAIL 0
