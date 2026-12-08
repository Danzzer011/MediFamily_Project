import { useEffect, useState } from 'react';

import { splitTimestamp, toTimestamp, validateDateTime } from '../../models/dateTime';
import { toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import { MEASUREMENT_TYPES, UNITS_BY_TYPE, type Measurement, type MeasurementType, type MeasurementUnit } from '../../models/Measurement';
import { parsePositiveNumber, parsePositiveWholeNumber } from '../../models/numbers';
import { measurementRepository } from '../../repositories/measurementRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

// null = showing the list, 'new' = adding, otherwise the measurement being edited.
type Editing = null | 'new' | Measurement;
type FormErrors = { value: string; diastolic: string; date: string; time: string };
const NO_ERRORS: FormErrors = { value: '', diastolic: '', date: '', time: '' };
const CHART_SIZE = 7; // how many recent readings the chart shows

// ViewModel for the Health Measurements page (FR08): list with a type filter, add, edit and delete.
// It only stores and shows the numbers: no diagnosis, no warnings, no daily-entry rule.
export function useMeasurementsViewModel(profileId: string) {
  const { reloadKey, reload } = useReloadOnFocus();

  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState<'all' | MeasurementType>('all');

  // form state
  const [editing, setEditing] = useState<Editing>(null);
  const [type, setType] = useState<MeasurementType>('blood pressure');
  const [unit, setUnit] = useState<MeasurementUnit>('mmHg');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [value, setValue] = useState(''); // systolic for blood pressure
  const [diastolic, setDiastolic] = useState('');
  const [errors, setErrors] = useState<FormErrors>(NO_ERRORS);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  // true after a save or delete was refused because someone else changed or deleted the reading
  const [staleRecord, setStaleRecord] = useState(false);

  // delete confirmation
  const [pendingDelete, setPendingDelete] = useState<Measurement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), measurementRepository.list(profileId)])
      .then(([loadedProfile, loadedList]) => {
        if (!active) return;
        setLoadError('');
        setProfile(loadedProfile);
        setMeasurements(loadedList);
      })
      .catch((error) => {
        if (!active) return;
        setProfile(null);
        setLoadError(toAppError(error).message);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, reloadKey]);

  const visible = filter === 'all' ? measurements : measurements.filter((m) => m.type === filter);

  // The chart shows the last few readings of the chosen type, oldest first. Glucose and weight
  // can be saved in two units, so it only uses the readings in the same unit as the newest one.
  const chartReadings =
    filter === 'all' || visible.length === 0
      ? []
      : visible.filter((m) => m.unit === visible[0].unit).slice(0, CHART_SIZE).reverse();

  // the newest reading of each type, for the summary strip at the top (the list is newest first)
  const latestByType = MEASUREMENT_TYPES.map((t) => ({ type: t, reading: measurements.find((m) => m.type === t) ?? null }));

  // picking a type also picks that type's default unit
  function changeType(next: MeasurementType) {
    setType(next);
    setUnit(UNITS_BY_TYPE[next][0]);
    setErrors(NO_ERRORS);
  }

  // times are read and shown in the profile's time zone
  const zone = profile?.timeZone ?? 'UTC';
  const existing = editing !== null && editing !== 'new' ? editing : null; // the reading being edited

  function startAdding() {
    setEditing('new');
    changeType(filter === 'all' ? 'blood pressure' : filter);
    setDate(splitTimestamp(new Date().toISOString(), zone).date);
    setTime('08:00');
    setValue('');
    setDiastolic('');
    setFormError('');
    setStaleRecord(false);
  }

  function startEditing(measurement: Measurement) {
    const parts = splitTimestamp(measurement.measuredAt, zone);
    setEditing(measurement);
    setType(measurement.type);
    setUnit(measurement.unit);
    setDate(parts.date);
    setTime(parts.time);
    setValue(String(measurement.value));
    setDiastolic(measurement.diastolic === null ? '' : String(measurement.diastolic));
    setErrors(NO_ERRORS);
    setFormError('');
    setStaleRecord(false);
  }

  // After a refused save the list is outdated too, so cancelling also shows the latest.
  function cancelEditing() {
    if (staleRecord) {
      reloadLatest();
      return;
    }
    setEditing(null);
  }

  // Only when the user asks: throws away the unsaved form and shows the latest saved readings.
  function reloadLatest() {
    setEditing(null);
    setPendingDelete(null);
    setFormError('');
    setDeleteError('');
    setStaleRecord(false);
    reload();
  }

  async function save() {
    if (saving || !editing) return;
    const isPressure = type === 'blood pressure';
    // blood pressure is saved as whole numbers; glucose and weight keep their decimals, like 6.1 or 82.4
    const first = isPressure ? parsePositiveWholeNumber(value) : parsePositiveNumber(value);
    const second = isPressure ? parsePositiveWholeNumber(diastolic) : null;
    const dateTime = validateDateTime(date, time);
    const next: FormErrors = {
      value: first === null ? (isPressure ? 'Enter the top number as a whole number, like 130.' : 'Enter a number above zero.') : '',
      diastolic: isPressure && second === null ? 'Enter the bottom number as a whole number, like 85.' : '',
      date: dateTime.date ?? '',
      time: dateTime.time ?? '',
    };
    setErrors(next);
    if (next.value || next.diastolic || next.date || next.time || first === null) return;

    const input = {
      type,
      measuredAt: toTimestamp(date, time, zone),
      value: first,
      diastolic: isPressure ? second : null,
      unit,
    };
    setSaving(true);
    setFormError('');
    try {
      // an edit sends the version that was opened, so it cannot overwrite someone else's newer change
      if (editing === 'new') await measurementRepository.create(profileId, input);
      else await measurementRepository.update(profileId, editing.id, editing.version, input);
      if (filter !== 'all' && filter !== type) setFilter('all'); // otherwise the saved reading would be hidden
      setEditing(null);
      reload();
    } catch (error) {
      const appError = toAppError(error);
      setFormError(
        appError.code === 'stale_record'
          ? 'This reading was changed or deleted by someone else, so your changes were not saved. Your edits are still in the form.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record'); // the form keeps the user's edits until they choose to reload
    }
    setSaving(false);
  }

  function askToDelete(measurement: Measurement) {
    setDeleteError('');
    setPendingDelete(measurement); // keeps the version that was shown, for the delete request
  }

  function cancelDelete() {
    setPendingDelete(null);
    // nothing typed would be lost when the list was opened directly, so show the latest straight away
    if (staleRecord && editing === null) reloadLatest();
  }

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await measurementRepository.remove(profileId, pendingDelete.id, pendingDelete.version);
      setPendingDelete(null);
      setEditing(null); // the edit form belonged to the deleted reading
      reload();
    } catch (error) {
      const appError = toAppError(error);
      setDeleteError(
        appError.code === 'stale_record'
          ? 'This reading was changed or deleted by someone else, so it was not deleted. Close this message and reload to see the latest version.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record');
    }
    setDeleting(false);
  }

  return {
    profile,
    visible,
    chartReadings,
    latestByType,
    total: measurements.length,
    loading,
    loadError,
    zone,
    filter,
    setFilter,
    editing,
    existing,
    isNew: editing === 'new',
    type,
    unit,
    date,
    time,
    value,
    diastolic,
    errors,
    formError,
    saving,
    staleRecord,
    reloadLatest,
    changeType,
    setUnit,
    setDate,
    setTime,
    setValue,
    setDiastolic,
    startAdding,
    startEditing,
    cancelEditing,
    save,
    pendingDelete,
    deleting,
    deleteError,
    askToDelete,
    cancelDelete,
    confirmDelete,
  };
}
