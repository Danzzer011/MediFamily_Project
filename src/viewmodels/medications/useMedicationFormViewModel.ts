import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../../context/SessionContext';
import { todayIsoDate } from '../../models/dates';
import { AppError, toAppError } from '../../models/errors';
import { validateMedicationForm } from '../../models/medicationValidation';
import { medicationRepository } from '../../repositories/medicationRepository';
import { prescriptionRepository } from '../../repositories/prescriptionRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { refreshAfterSave } from './medicationReminderActions';

// One reminder time row in the form. `key` is a stable id for React lists.
export type TimeInput = { key: string; value: string };

let nextTimeKey = 0;
function newTimeRow(value = ''): TimeInput {
  nextTimeKey += 1;
  return { key: `time-${nextTimeKey}`, value };
}

// Details of a prescribed medicine, when a schedule is created from a prescription (FR04).
export type FromPrescription = {
  prescriptionId: string;
  prescriptionVersion: number;
  medicineId: string;
  name: string;
  /** The instructions exactly as written on the prescription. */
  dosage: string;
};

/** What happened when the user pressed Save or confirmed Remove. */
export type SaveOutcome = {
  done: boolean;
  /** Shown after a successful save, e.g. the reminders or the prescription link could not be updated. */
  warning: string;
};

const NOT_DONE: SaveOutcome = { done: false, warning: '' };

// ViewModel for adding a medication (no medicationId) or editing / removing one (FR03).
// With `fromPrescription`, the form starts with the prescribed medicine's name and written
// instructions, and the new schedule is linked to that prescription medicine.
export function useMedicationFormViewModel(profileId: string, medicationId?: string, fromPrescription?: FromPrescription) {
  const { account } = useSession();
  const isEditing = medicationId !== undefined;

  const [profileName, setProfileName] = useState('');
  const [name, setName] = useState(fromPrescription?.name ?? '');
  const [dosage, setDosage] = useState(fromPrescription?.dosage ?? '');
  // From a prescription, the times and start date are left empty on purpose: written
  // instructions such as "twice daily" are ambiguous, so the user enters the exact schedule.
  const [times, setTimes] = useState<TimeInput[]>(() => [newTimeRow(fromPrescription ? '' : '08:00')]);
  const [startDate, setStartDate] = useState(fromPrescription ? '' : todayIsoDate());
  const [endDate, setEndDate] = useState('');
  const [version, setVersion] = useState(0); // the version we loaded, sent back when saving

  const [nameError, setNameError] = useState('');
  const [dosageError, setDosageError] = useState('');
  const [timeErrors, setTimeErrors] = useState<Record<string, string>>({});
  const [timesError, setTimesError] = useState('');
  const [startError, setStartError] = useState('');
  const [endError, setEndError] = useState('');
  const [formError, setFormError] = useState('');
  const [staleRecord, setStaleRecord] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const busy = useRef(false); // blocks a second tap before React has re-rendered
  // true once the user has typed or changed anything that is not saved yet
  const dirty = useRef(false);
  const firstFocus = useRef(true);

  // Coming back to this page (e.g. from Update stock, which changes the medication's version)
  // loads the latest saved version, unless the user has unsaved edits that must be kept.
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      if (medicationId && !dirty.current && !busy.current) setReloadCount((count) => count + 1);
    }, [medicationId]),
  );

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // load the profile's name (shown as "For …"), and when editing, the saved medication
  useEffect(() => {
    let active = true;
    Promise.all([
      profileRepository.getProfile(profileId),
      medicationId ? medicationRepository.getMedication(medicationId) : Promise.resolve(null),
    ])
      .then(([profile, medication]) => {
        if (!active) return;
        setLoadError('');
        setProfileName(profile.name);
        if (medication) {
          if (medication.profileId !== profileId) throw new AppError('not_found', 'This medication is not part of this profile.');
          setName(medication.name);
          setDosage(medication.dosageInstructions);
          setTimes(medication.reminderTimes.map((time) => newTimeRow(time)));
          setStartDate(medication.treatmentStart);
          setEndDate(medication.treatmentEnd ?? '');
          setVersion(medication.version);
          dirty.current = false;
          setTimeErrors({});
          setStaleRecord(false);
          setFormError('');
        }
      })
      .catch((error) => active && setLoadError(toAppError(error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, medicationId, reloadCount]);

  function changeName(text: string) {
    dirty.current = true;
    setName(text);
    setNameError('');
    setFormError('');
  }

  function changeDosage(text: string) {
    dirty.current = true;
    setDosage(text);
    setDosageError('');
    setFormError('');
  }

  function changeStartDate(text: string) {
    dirty.current = true;
    setStartDate(text);
    setStartError('');
    setEndError('');
    setFormError('');
  }

  function changeEndDate(text: string) {
    dirty.current = true;
    setEndDate(text);
    setEndError('');
    setFormError('');
  }

  function addTime() {
    dirty.current = true;
    setTimes((current) => [...current, newTimeRow()]);
    setTimesError('');
  }

  function removeTime(key: string) {
    dirty.current = true;
    setTimes((current) => current.filter((t) => t.key !== key));
    setTimeErrors((current) => ({ ...current, [key]: '' }));
  }

  function changeTime(key: string, text: string) {
    dirty.current = true;
    setTimes((current) => current.map((t) => (t.key === key ? { ...t, value: text } : t)));
    setTimeErrors((current) => ({ ...current, [key]: '' }));
    setTimesError('');
    setFormError('');
  }

  // throws away unsaved changes and loads the latest saved version
  function reloadLatest() {
    setLoading(true);
    setReloadCount((count) => count + 1);
  }

  async function save(): Promise<SaveOutcome> {
    if (busy.current) return NOT_DONE;

    // 1. check the form with the same rules the repository uses
    const result = validateMedicationForm({
      name,
      dosage,
      times: times.map((t) => t.value),
      startDate,
      endDate,
    });
    setTimes((current) => current.map((t, i) => ({ ...t, value: result.normalisedTimes[i] ?? t.value })));
    setFormError('');
    if (!result.ok) {
      const { errors } = result;
      setNameError(errors.name);
      setDosageError(errors.dosage);
      setStartError(errors.startDate);
      setEndError(errors.endDate);
      setTimesError(errors.timesList);
      setTimeErrors(Object.fromEntries(times.map((t, i) => [t.key, errors.times[i] ?? ''])));
      return NOT_DONE;
    }

    // 2. save through the repository; the typed values stay in the form if this fails
    busy.current = true;
    setSaving(true);
    try {
      let warning = '';
      if (medicationId) {
        await medicationRepository.updateMedication(profileId, medicationId, version, result.input);
      } else {
        const created = await medicationRepository.createMedication(profileId, result.input);
        if (fromPrescription) {
          // The schedule is saved either way. A failed link is reported, not hidden.
          try {
            await prescriptionRepository.linkMedication(
              profileId,
              fromPrescription.prescriptionId,
              fromPrescription.prescriptionVersion,
              fromPrescription.medicineId,
              created.id,
            );
          } catch {
            warning =
              'The medication schedule was saved, but it could not be linked to the prescription because the prescription ' +
              'was changed or removed meanwhile. Open the prescription and link it with “Edit prescription”.';
          }
        }
      }
      // 3. bring this phone's reminders up to date with the saved schedule
      const reminderWarning = await refreshAfterSave(account?.id, profileId);
      return { done: true, warning: [warning, reminderWarning].filter(Boolean).join('\n\n') };
    } catch (error) {
      const appError = toAppError(error);
      setFormError(
        appError.code === 'stale_record'
          ? 'This medication was changed or removed after you opened it (on another screen or by someone sharing this profile), so your changes were not saved. ' +
              'Your edits are still in the form. Load the latest version to continue.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record');
      return NOT_DONE;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  function askToDelete() {
    setDeleteError('');
    setConfirmingDelete(true);
  }

  function cancelDelete() {
    setConfirmingDelete(false);
    setDeleteError('');
  }

  async function confirmDelete(): Promise<SaveOutcome> {
    if (!medicationId || busy.current) return NOT_DONE;
    busy.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      await medicationRepository.deleteMedication(profileId, medicationId, version);
      setConfirmingDelete(false);
      // the removed medication's pending reminders are cancelled here
      const warning = await refreshAfterSave(account?.id, profileId);
      return { done: true, warning };
    } catch (error) {
      const appError = toAppError(error);
      setDeleteError(
        appError.code === 'stale_record'
          ? 'This medication was changed or removed by someone else. Close this message and load the latest version.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record');
      return NOT_DONE;
    } finally {
      busy.current = false;
      setDeleting(false);
    }
  }

  return {
    isEditing,
    profileName,
    fromPrescription: fromPrescription ?? null,
    name,
    dosage,
    times,
    startDate,
    endDate,
    nameError,
    dosageError,
    timeErrors,
    timesError,
    startError,
    endError,
    formError,
    staleRecord,
    loading,
    loadError,
    saving,
    confirmingDelete,
    deleting,
    deleteError,
    changeName,
    changeDosage,
    changeStartDate,
    changeEndDate,
    addTime,
    removeTime,
    changeTime,
    reloadLatest,
    save,
    askToDelete,
    cancelDelete,
    confirmDelete,
  };
}
