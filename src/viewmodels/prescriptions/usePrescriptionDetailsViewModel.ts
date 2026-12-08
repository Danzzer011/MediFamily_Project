import { useEffect, useRef, useState } from 'react';

import { toAppError } from '../../models/errors';
import type { Medication } from '../../models/Medication';
import type { PrescriptionWithAttachment } from '../../models/Prescription';
import { medicationRepository } from '../../repositories/medicationRepository';
import { prescriptionRepository } from '../../repositories/prescriptionRepository';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

// ViewModel for one prescription's page (FR04): its details, medicines with their linked
// schedules, the attachment, and deleting it. Deleting removes only the prescription and its
// medicine rows; linked medication schedules and the attached document are kept.
export function usePrescriptionDetailsViewModel(profileId: string, prescriptionId: string) {
  const { reloadKey, reload } = useReloadOnFocus({ onForeground: true });

  const [prescription, setPrescription] = useState<PrescriptionWithAttachment | null>(null);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const busy = useRef(false); // blocks a second tap before React has re-rendered

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([prescriptionRepository.getPrescription(prescriptionId), medicationRepository.listMedications(profileId)])
      .then(([loaded, profileMedications]) => {
        if (!active) return;
        if (loaded.profileId !== profileId) {
          setPrescription(null);
          setLoadError('This prescription is not part of this profile.');
          return;
        }
        setLoadError('');
        setPrescription(loaded);
        setMedications(profileMedications);
      })
      .catch((error) => {
        if (!active) return;
        setPrescription(null);
        setLoadError(toAppError(error).message);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [profileId, prescriptionId, reloadKey]);

  // the schedule a prescribed medicine is linked to, if it still exists
  function linkedMedication(medicationId: string | null): Medication | null {
    return medications.find((m) => m.id === medicationId) ?? null;
  }

  function askToDelete() {
    setDeleteError('');
    setConfirmingDelete(true);
  }

  function cancelDelete() {
    setConfirmingDelete(false);
    setDeleteError('');
  }

  // returns true when the prescription was deleted
  async function confirmDelete(): Promise<boolean> {
    if (!prescription || busy.current) return false;
    busy.current = true;
    setDeleting(true);
    setDeleteError('');
    try {
      await prescriptionRepository.deletePrescription(profileId, prescription.id, prescription.version);
      setConfirmingDelete(false);
      return true;
    } catch (error) {
      const appError = toAppError(error);
      setDeleteError(
        appError.code === 'stale_record'
          ? 'This prescription was changed or deleted by someone else, so it was not deleted. The latest version is being loaded — check it, then confirm again.'
          : appError.message,
      );
      if (appError.code === 'stale_record') reload();
      return false;
    } finally {
      busy.current = false;
      setDeleting(false);
    }
  }

  return {
    prescription,
    loading,
    loadError,
    confirmingDelete,
    deleting,
    deleteError,
    reload,
    linkedMedication,
    askToDelete,
    cancelDelete,
    confirmDelete,
  };
}
