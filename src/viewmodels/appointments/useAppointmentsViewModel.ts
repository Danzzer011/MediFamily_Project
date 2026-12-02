import { useEffect, useState } from 'react';

import type { Appointment, AppointmentStatus } from '../../models/Appointment';
import { daysUntil, splitTimestamp, toTimestamp, validateDateTime } from '../../models/dateTime';
import { toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import { MAX_LOCATION_LENGTH, MAX_NOTES_LENGTH, tooLongMessage } from '../../models/text';
import { toOptionalText, validateDoctorName } from '../../models/validation';
import { appointmentRepository } from '../../repositories/appointmentRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

// null = showing the list, 'new' = adding, otherwise the appointment being edited.
type Editing = null | 'new' | Appointment;
type FormErrors = { doctor: string; date: string; time: string; location: string; notes: string };
const NO_ERRORS: FormErrors = { doctor: '', date: '', time: '', location: '', notes: '' };

// ViewModel for the Appointments page (FR05): list, add, edit and delete for the selected profile.
export function useAppointmentsViewModel(profileId: string) {
  const { reloadKey, reload } = useReloadOnFocus();

  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // UI only for now: the real per-phone reminder setting comes in Phase 2.
  const [remindersOn, setRemindersOn] = useState(false);
  const [exportMessage, setExportMessage] = useState('');

  // form state
  const [editing, setEditing] = useState<Editing>(null);
  const [doctor, setDoctor] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<AppointmentStatus>('scheduled');
  const [errors, setErrors] = useState<FormErrors>(NO_ERRORS);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  // true after a save or delete was refused because someone else changed or deleted the appointment
  const [staleRecord, setStaleRecord] = useState(false);

  // delete confirmation
  const [pendingDelete, setPendingDelete] = useState<Appointment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), appointmentRepository.list(profileId)])
      .then(([loadedProfile, loadedList]) => {
        if (!active) return;
        setLoadError('');
        setProfile(loadedProfile);
        setAppointments(loadedList);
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

  // times are read and shown in the profile's time zone
  const zone = profile?.timeZone ?? 'UTC';

  // "Coming up" (soonest first) and "Earlier" (newest first). A passed date never changes a status by itself.
  const nowIso = new Date().toISOString();
  const upcoming = appointments.filter((a) => a.startsAt >= nowIso);
  const earlier = appointments.filter((a) => a.startsAt < nowIso).reverse();
  const next = upcoming.find((a) => a.status === 'scheduled') ?? null;
  const daysToNext = next ? daysUntil(next.startsAt, zone) : 0;
  const existing = editing !== null && editing !== 'new' ? editing : null; // the appointment being edited

  function startAdding() {
    setEditing('new');
    setDoctor('');
    setDate(splitTimestamp(new Date().toISOString(), zone).date);
    setTime('09:00');
    setLocation('');
    setNotes('');
    setStatus('scheduled'); // new appointments start as scheduled
    setErrors(NO_ERRORS);
    setFormError('');
    setStaleRecord(false);
  }

  function startEditing(appointment: Appointment) {
    const parts = splitTimestamp(appointment.startsAt, zone);
    setEditing(appointment);
    setDoctor(appointment.doctorName);
    setDate(parts.date);
    setTime(parts.time);
    setLocation(appointment.location ?? '');
    setNotes(appointment.notes ?? '');
    setStatus(appointment.status);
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

  // Only when the user asks: throws away the unsaved form and shows the latest saved appointments.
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
    const dateTime = validateDateTime(date, time);
    const problems: FormErrors = {
      doctor: validateDoctorName(doctor) ?? '',
      date: dateTime.date ?? '',
      time: dateTime.time ?? '',
      location: tooLongMessage(location, MAX_LOCATION_LENGTH),
      notes: tooLongMessage(notes, MAX_NOTES_LENGTH),
    };
    setErrors(problems);
    if (Object.values(problems).some(Boolean)) return;

    const input = {
      doctorName: doctor.trim(),
      startsAt: toTimestamp(date, time, zone),
      location: toOptionalText(location),
      notes: toOptionalText(notes),
      status,
    };
    setSaving(true);
    setFormError('');
    try {
      // an edit sends the version that was opened, so it cannot overwrite someone else's newer change
      if (editing === 'new') await appointmentRepository.create(profileId, input);
      else await appointmentRepository.update(profileId, editing.id, editing.version, input);
      setEditing(null);
      reload();
    } catch (error) {
      const appError = toAppError(error);
      setFormError(
        appError.code === 'stale_record'
          ? 'This appointment was changed or deleted by someone else, so your changes were not saved. Your edits are still in the form.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record'); // the form keeps the user's edits until they choose to reload
    }
    setSaving(false);
  }

  function askToDelete(appointment: Appointment) {
    setDeleteError('');
    setPendingDelete(appointment); // keeps the version that was shown, for the delete request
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
      await appointmentRepository.remove(profileId, pendingDelete.id, pendingDelete.version);
      setPendingDelete(null);
      setEditing(null); // the edit form belonged to the deleted appointment
      reload();
    } catch (error) {
      const appError = toAppError(error);
      setDeleteError(
        appError.code === 'stale_record'
          ? 'This appointment was changed or deleted by someone else, so it was not deleted. Close this message and reload to see the latest version.'
          : appError.message,
      );
      setStaleRecord(appError.code === 'stale_record');
    }
    setDeleting(false);
  }

  // UI only: the real one-time copy to Google Calendar comes later.
  function exportToGoogleCalendar(appointment: Appointment) {
    setExportMessage(
      `Export is not connected yet. Later it will make a one-time copy of the visit with ${appointment.doctorName} in Google Calendar. Changes made afterwards will not be synced.`,
    );
  }

  return {
    profile,
    zone,
    upcoming,
    earlier,
    next,
    daysToNext,
    hasAppointments: appointments.length > 0,
    loading,
    loadError,
    remindersOn,
    setRemindersOn,
    exportMessage,
    editing,
    existing,
    isNew: editing === 'new',
    doctor,
    date,
    time,
    location,
    notes,
    status,
    errors,
    formError,
    saving,
    staleRecord,
    reloadLatest,
    setDoctor,
    setDate,
    setTime,
    setLocation,
    setNotes,
    setStatus,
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
    exportToGoogleCalendar,
  };
}
