import { useEffect, useState } from 'react';

import { splitTimestamp } from '../../models/dateTime';
import { toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import type { Symptom } from '../../models/Symptom';
import { validateSymptomForm, type SymptomFormErrors, type SymptomFormValues } from '../../models/symptomValidation';
import { profileRepository } from '../../repositories/profileRepository';
import { symptomRepository } from '../../repositories/symptomRepository';
import { voiceDiaryRepository } from '../../repositories/voiceDiaryRepository';
import { deleteSymptom } from './deleteSymptom';

const EMPTY: SymptomFormValues = { name: '', severity: null, date: '', time: '', duration: '', notes: '', bodyArea: null };

// ViewModel for the add / edit symptom page (FR10). Without a symptomId it adds a new entry.
export function useSymptomFormViewModel(profileId: string, symptomId?: string) {
  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [existing, setExisting] = useState<Symptom | null>(null);
  const [values, setValues] = useState<SymptomFormValues>(EMPTY);
  const [errors, setErrors] = useState<SymptomFormErrors>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [formError, setFormError] = useState('');
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Loaded once, not on every focus, so what the user is typing is never overwritten.
  useEffect(() => {
    let active = true;
    Promise.all([
      profileRepository.getProfile(profileId),
      symptomId ? symptomRepository.get(profileId, symptomId) : Promise.resolve(null),
    ])
      .then(([loadedProfile, symptom]) => {
        if (!active) return;
        const when = splitTimestamp(symptom?.startedAt ?? new Date().toISOString(), loadedProfile.timeZone);
        setProfile(loadedProfile);
        setExisting(symptom);
        setValues(
          symptom
            ? {
                name: symptom.name,
                severity: symptom.severity,
                date: when.date,
                time: when.time,
                duration: String(symptom.durationMinutes),
                notes: symptom.notes ?? '',
                bodyArea: symptom.bodyArea,
              }
            : { ...EMPTY, date: when.date, time: when.time },
        );
        setErrors({});
        setFormError('');
        setStale(false);
        setLoadError('');
      })
      .catch((error) => active && setLoadError(toAppError(error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, symptomId, reloadKey]);

  function change<K extends keyof SymptomFormValues>(field: K, value: SymptomFormValues[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  // Returns true when the entry was saved, so the page can close.
  async function save(): Promise<boolean> {
    if (saving || !profile) return false;
    const result = validateSymptomForm(values, profile.timeZone);
    setErrors(result.errors ?? {});
    if (!result.input) return false;

    setSaving(true);
    setFormError('');
    try {
      if (existing) await symptomRepository.update(profileId, existing.id, existing.version, result.input);
      else await symptomRepository.create(profileId, result.input);
      return true;
    } catch (error) {
      const appError = toAppError(error);
      setFormError(appError.message);
      setStale(appError.code === 'stale_record');
      setSaving(false);
      return false;
    }
  }

  // Returns true when the entry was deleted.
  async function confirmDelete(): Promise<boolean> {
    if (!existing || deleting) return false;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteSymptom(symptomRepository, voiceDiaryRepository, profileId, existing);
      setConfirmingDelete(false);
      return true;
    } catch (error) {
      setDeleteError(toAppError(error).message);
      setDeleting(false);
      return false;
    }
  }

  function askToDelete() {
    setDeleteError('');
    setConfirmingDelete(true);
  }

  return {
    profile,
    existing,
    values,
    errors,
    loading,
    loadError,
    formError,
    stale,
    saving,
    change,
    save,
    reload: () => setReloadKey((key) => key + 1),
    confirmingDelete,
    deleting,
    deleteError,
    askToDelete,
    cancelDelete: () => setConfirmingDelete(false),
    confirmDelete,
  };
}
