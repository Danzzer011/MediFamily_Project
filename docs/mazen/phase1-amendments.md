# Phase 1 report amendments: Mazen's sections (FR03, FR04, FR06)

Source: `medifamily_phase1.pdf` (21 pages). Only the PDF was available, not an editable Word file, so this document gives **replacement text** for the affected sections plus editable Mermaid diagram sources. Paste them into the team's report. Teammates' sections and unrelated wording are not changed.

The written instructor feedback was not supplied in this session. The only feedback point known is the one quoted in the team plan: **"the Phase 1 feedback specifically asks for a more detailed architecture justification"**. §4 below addresses it for this module. If there is more feedback, add it here.

---

## 1. Corrections to existing text

### 1.1 Section 6.4 (page 20): deletion rule contradiction (correction)

**Current sentence (wrong):** "If you delete the prescription, the prescription and any schedule attached to it are also deleted."

**Replace with:** "Deleting a prescription removes the prescription and its written medicine rows only. Linked medication schedules and the attached medical document are separate records and are kept; only the links disappear."

Why: the old sentence contradicts FR04 (page 2), the deletion table in §6.6 (page 21) and the team allocation. Implemented and tested in `demoPrescriptionRepository.deletePrescription` and `mazenRepositoryContract.test.ts`.

### 1.2 Section 6.4 (page 20): unclear medicine-list sentence

**Current:** "The medicine list is not in the same order as the attached medication schedule…"

**Replace with:** "Each prescription stores its medicines as written (name and instructions) in `prescription_medicines`. A row can optionally link to a medication schedule of the same profile. Editing or deleting that schedule never changes the written prescription."

### 1.3 Section 4.3 table (page 14): stock wording

"Not tracked" is renamed **"Not recorded"** in the app. Unknown stock is never shown as 0.

---

## 2. Updated requirement implementation notes

### FR03: medication schedules and reminders (as implemented)
- Fields: name, dosage instructions, one or more distinct 24-hour daily times, start date, optional end date (blank = no end). All text is trimmed and dates must be real calendar dates.
- Reminders are a per-account, per-profile, **per-device** setting stored on the phone. Turning them on asks for notification permission. If permission is denied, the app explains how to allow it and offers "Retry reminders".
- Reminder times are read in the **profile's time zone** and fall only inside the treatment period. Each notification names the person and the medication. It never records a dose and never changes stock.
- The phone keeps the next 7 days of doses scheduled and tops them up whenever the app starts, returns to the foreground, loads the list or saves a change. A medication with no end date keeps getting reminders until it is removed.
- Deleting or changing a medication, ending a treatment, switching reminders off, losing access or signing out cancels the affected pending reminders. Other modules' notifications are not touched.

### FR04: prescriptions (as implemented)
- Doctor, speciality, visit date (not in the future), one or more written medicines, each with an optional link to a schedule of the same profile.
- The prescription and its medicine rows are saved together, all or nothing.
- "Create medication schedule" opens the medication form pre-filled with the name and written instructions. Times and start date are left empty on purpose, because written instructions are ambiguous.
- Attachment: a new photo or PDF is stored **once** as a medical document (FR07, Mohab's repository) and linked. An existing medical document can be linked instead. Removing the attachment only unlinks it.
- If the attached document was deleted, the prescription page says so and its written details stay unchanged.

### FR06: stock (as implemented)
- Quantity, unit and threshold are either all recorded or all "Not recorded". Amounts are 0 to 100,000 with at most 2 decimals; capsules and doses must be whole numbers.
- The refill alert appears when quantity ≤ threshold and clears as soon as it rises above. It is calculated from the saved values and never stored.
- The − button cannot go below 0. Reminders never reduce stock.

---

## 3. Use case and activity updates (editable sources)

### 3.1 Use cases (Mazen's part, no change of actors)

```mermaid
flowchart LR
  U((Registered user<br/>creator or member))
  U --> MM[Manage medications and reminders]
  U --> TS[Track medicine stock]
  U --> MP[Manage prescriptions]
  MM -. include .-> SP[Select profile]
  TS -. include .-> SP
  MP -. include .-> SP
  RA[Receive refill alert] -. extend .-> TS
  CS[Create schedule from prescription] -. extend .-> MP
  LS[Link prescribed medicine to schedule] -. extend .-> MP
  AF[Attach or link medical document] -. extend .-> MP
  CD[Confirm deletion] -. include .-> MM
  CD -. include .-> MP
  ER[Enable reminders on this device] -. extend .-> MM
```

Change from Phase 1: "Link prescribed medicine to schedule" and "Enable reminders on this device" are shown explicitly, and "Attach File" now reads "Attach or link medical document".

### 3.2 Activity: saving a medication (replaces the generic §3.4 flow for this module)

```mermaid
flowchart TD
  A[User presses Save] --> B{Form valid?}
  B -- no --> B1[Show field errors, keep input]
  B -- yes --> C[Send change with loaded version]
  C --> D{Server result}
  D -- offline / error --> D1[Show error, keep input, allow retry]
  D -- stale version --> D2[Explain change by someone else, offer Load latest]
  D -- saved --> E[Reconcile this phone's reminders]
  E --> F{Reminders updated?}
  F -- yes --> G[Return to list]
  F -- no --> H[Say: saved, but reminders not updated. Offer Retry reminders]
```

### 3.3 Activity: deleting a prescription

```mermaid
flowchart TD
  A[Delete prescription] --> B[Confirmation dialog: schedules and document are kept]
  B -- cancel --> Z[Nothing changes]
  B -- confirm --> C{Version still current?}
  C -- no --> C1[Load latest version, ask to confirm again]
  C -- yes --> D[Remove prescription + its medicine rows]
  D --> E[Linked schedules and medical document remain]
```

### 3.4 Activity: reminder reconciliation

```mermaid
flowchart TD
  T[App start / foreground / list load / after save] --> P{Profile still accessible?}
  P -- no --> X[Cancel this profile's reminders, switch off]
  P -- yes --> R{Reminders on AND permission granted?}
  R -- no --> C[Cancel this profile's pending medication reminders]
  R -- yes --> PL[Plan next 7 days in profile time zone]
  PL --> DF[Compare with pending notifications by identifier]
  DF --> S[Schedule missing, cancel no-longer-wanted]
```

---

## 4. MVVM justification for this module (addresses the architecture feedback)

MediFamily uses MVVM because several family members edit the same records, reminders depend on device APIs, and the storage backend is being replaced (demo adapter → Supabase). In this module:

- **View** (`MedicationFormScreen.tsx`) only renders fields, wires `onPress` to the ViewModel and shows its errors. It contains no validation or storage code.
- **ViewModel** (`useMedicationFormViewModel.ts`) holds the form state, runs `validateMedicationForm`, calls `medicationRepository` with the loaded `version`, handles stale or offline errors, blocks double taps and asks the reminder actions to reconcile. It can be tested without rendering.
- **Model** (`medicationValidation.ts`, `stock.ts`, `reminderPlan.ts`) contains pure rules that are unit-tested directly (108 tests in total). The repository calls the same validation, so the rules are not only in the UI.
- **Repository** (`medicationRepository.ts`) is the only data access. The demo adapter will be swapped for a Supabase adapter without changing Views or ViewModels.
- **Services** (`notificationService.ts`, `medicationReminders.ts`) isolate `expo-notifications` and AsyncStorage, so tests mock only these boundaries.

Concrete benefit: the prescription attachment was moved from the prescription repository to Mohab's document repository by changing one repository interface and one ViewModel. No screen logic was rewritten.

---

## 5. Data relationships (updated statements for §6.2 and §6.3)

- `medications` (1) ← (0..n) `prescription_medicines.medication_id` (nullable link; cleared when the medication is deleted; the parent prescription's version increases).
- `prescriptions` (1) → (1..n) `prescription_medicines` (deleted with the prescription).
- `prescriptions.attachment_document_id` → `medical_documents.id` (nullable, same profile; cleared when the document is deleted).
- Stock fields live on `medications`; the refill alert is computed, not stored.
- Device-local only: `medifamily:reminders:<account>:<profile>` = `{ enabled, scheduledIds }`.

## 6. Screenshots

I did not insert new screenshots. Screens were checked in the web preview, but screenshots for the report should be taken by the student on a phone, after the Supabase integration.
