import { useEffect, useState } from 'react';

import { useSession } from '../../context/SessionContext';
import type { Appointment, AppointmentStatus } from '../../models/Appointment';
import { daysUntil, splitTimestamp, toTimestamp, validateDateTime } from '../../models/dateTime';
import { toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import { MAX_LOCATION_LENGTH, MAX_NOTES_LENGTH, tooLongMessage } from '../../models/text';
import { toOptionalText, validateDoctorName } from '../../models/validation';
import { appointmentRepository } from '../../repositories/appointmentRepository';
import { profileRepository } from '../../repositories/profileRepository';
import {
  APPOINTMENT_REMINDER_OFFSET_OPTIONS,
  DEFAULT_APPOINTMENT_REMINDER_OFFSETS,
  clearProfileAppointmentReminders,
  getAppointmentReminderSettings,
  setAppointmentReminderOffsets,
  setAppointmentRemindersEnabled,
  syncProfileAppointmentReminders,
} from '../../services/appointmentReminders';
import {
  exportAppointmentToCalendar,
  getExportedAppointmentIds,
} from '../../services/calendarExportService';
import {
  notificationsSupported,
  requestAppointmentNotificationPermission,
} from '../../services/notificationService';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

// null = showing the list, 'new' = adding, otherwise the appointment being edited.
type Editing = null | 'new' | Appointment;
type FormErrors = { doctor: string; date: string; time: string; location: string; notes: string };
const NO_ERRORS: FormErrors = { doctor: '', date: '', time: '', location: '', notes: '' };
const REMINDER_SYNC_ERROR =
  'Appointments are saved, but this phone’s reminders could not be updated. Try again later.';

// ViewModel for the Appointments page (FR05): list, add, edit and delete for the selected profile.
export function useAppointmentsViewModel(profileId: string) {
  const { account } = useSession();
  const { reloadKey, reload } = useReloadOnFocus();
  const accountId = account?.id ?? '';

  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Device-local appointment reminders (mf-apt:)
  const [remindersOn, setRemindersOnState] = useState(false);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>([...DEFAULT_APPOINTMENT_REMINDER_OFFSETS]);
  const [changingReminders, setChangingReminders] = useState(false);
  const [reminderError, setReminderError] = useState('');

  // One-time native calendar export
  const [pendingExport, setPendingExport] = useState<Appointment | null>(null);
  const [exportingAppointmentId, setExportingAppointmentId] = useState('');
  const [exportedAppointmentIds, setExportedAppointmentIds] = useState<Set<string>>(() => new Set());
  const [exportMessage, setExportMessage] = useState('');
  const [exportError, setExportError] = useState('');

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
      .then(async ([loadedProfile, loadedList]) => {
        if (!active) return;
        setLoadError('');
        setProfile(loadedProfile);
        setAppointments(loadedList);

        if (!accountId) return;
        try {
          const [settings, exported] = await Promise.all([
            getAppointmentReminderSettings(accountId, profileId),
            getExportedAppointmentIds(accountId),
          ]);
          if (active) {
            setRemindersOnState(settings.enabled);
            setReminderOffsets(settings.reminderOffsetsMinutes);
            setExportedAppointmentIds(exported);
          }
          await syncProfileAppointmentReminders(
            accountId,
            { id: loadedProfile.id, name: loadedProfile.name, timeZone: loadedProfile.timeZone },
            loadedList,
          );
          if (active) setReminderError('');
        } catch {
          if (active) setReminderError(REMINDER_SYNC_ERROR);
        }
      })
      .catch((error) => {
        if (!active) return;
        const appError = toAppError(error);
        setProfile(null);
        setLoadError(appError.message);
        if (accountId && (appError.code === 'not_found' || appError.code === 'not_allowed')) {
          clearProfileAppointmentReminders(accountId, profileId).catch(() => undefined);
        }
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, reloadKey, accountId]);

  // times are read and shown in the profile's time zone
  const zone = profile?.timeZone ?? 'UTC';

  // "Coming up" (soonest first) and "Earlier" (newest first). A passed date never changes a status by itself.
  const nowIso = new Date().toISOString();
  const upcoming = appointments.filter((a) => a.startsAt >= nowIso);
  const earlier = appointments.filter((a) => a.startsAt < nowIso).reverse();
  const next = upcoming.find((a) => a.status === 'scheduled') ?? null;
  const daysToNext = next ? daysUntil(next.startsAt, zone) : 0;
  const existing = editing !== null && editing !== 'new' ? editing : null; // the appointment being edited

  async function setRemindersOn(turnOn: boolean) {
    if (!accountId || !profile || changingReminders) return;
    setChangingReminders(true);
    setReminderError('');
    try {
      if (turnOn && (await requestAppointmentNotificationPermission()) !== 'granted') {
        setReminderError(
          'Notifications are turned off for MediFamily. Allow them in your phone’s settings, then try again.',
        );
        setChangingReminders(false);
        return;
      }
      const context = { id: profile.id, name: profile.name, timeZone: profile.timeZone };
      await setAppointmentRemindersEnabled(accountId, profileId, turnOn, context);
      await syncProfileAppointmentReminders(accountId, context, appointments);
      setRemindersOnState(turnOn);
    } catch {
      setReminderError(REMINDER_SYNC_ERROR);
    }
    setChangingReminders(false);
  }

  async function toggleReminderOffset(minutes: number) {
    if (!accountId || !profile || changingReminders) return;
    const isSelected = reminderOffsets.includes(minutes);
    if (isSelected && reminderOffsets.length <= 1) {
      setReminderError('Keep at least one reminder time selected.');
      return;
    }
    const nextOffsets = isSelected
      ? reminderOffsets.filter((value) => value !== minutes)
      : [...reminderOffsets, minutes];

    setChangingReminders(true);
    setReminderError('');
    try {
      const context = { id: profile.id, name: profile.name, timeZone: profile.timeZone };
      const normalized = await setAppointmentReminderOffsets(accountId, profileId, nextOffsets, context);
      await syncProfileAppointmentReminders(accountId, context, appointments);
      setReminderOffsets(normalized);
    } catch {
      setReminderError(REMINDER_SYNC_ERROR);
    }
    setChangingReminders(false);
  }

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
      if (accountId && profile) {
        syncProfileAppointmentReminders(
          accountId,
          { id: profile.id, name: profile.name, timeZone: profile.timeZone },
          appointments.filter((a) => a.id !== pendingDelete.id),
        ).catch(() => undefined);
      }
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

  async function performCalendarExport(appointment: Appointment, includeNotes: boolean) {
    if (!accountId || !profile || exportingAppointmentId) return;
    setExportingAppointmentId(appointment.id);
    setExportError('');
    setExportMessage('');
    try {
      const outcome = await exportAppointmentToCalendar(
        accountId,
        profile.name,
        profile.timeZone,
        appointment,
        { includeNotes },
      );
      if (outcome.status === 'exported' || outcome.status === 'already_exported') {
        setExportedAppointmentIds((prev) => new Set(prev).add(appointment.id));
        setExportMessage(outcome.message);
      } else if (outcome.status === 'cancelled') {
        setExportMessage(outcome.message);
      } else {
        setExportError(outcome.message);
      }
    } catch {
      setExportError('Could not export this appointment to your calendar. Please try again.');
    }
    setExportingAppointmentId('');
  }

  function exportToCalendar(appointment: Appointment) {
    if (!accountId || !profile || exportingAppointmentId) return;
    if (appointment.notes && !exportedAppointmentIds.has(appointment.id)) {
      setExportError('');
      setExportMessage('');
      setPendingExport(appointment);
      return;
    }
    void performCalendarExport(appointment, false);
  }

  function confirmCalendarExport(includeNotes: boolean) {
    const target = pendingExport;
    setPendingExport(null);
    if (!target) return;
    void performCalendarExport(target, includeNotes);
  }

  function cancelCalendarExport() {
    setPendingExport(null);
    setExportMessage('Calendar export was cancelled.');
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
    remindersSupported: notificationsSupported(),
    remindersOn,
    reminderOffsets,
    reminderOffsetOptions: APPOINTMENT_REMINDER_OFFSET_OPTIONS,
    changingReminders,
    reminderError,
    setRemindersOn,
    toggleReminderOffset,
    exportingAppointmentId,
    exportedAppointmentIds,
    pendingExport,
    exportMessage,
    exportError,
    confirmCalendarExport,
    cancelCalendarExport,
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
    exportToCalendar,
  };
}
