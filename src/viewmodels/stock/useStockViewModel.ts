import { useEffect, useState } from 'react';

import type { Medication } from '../../models/Medication';
import { refillStatus } from '../../models/stock';
import { medicationRepository } from '../../repositories/medicationRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { failedState, loadedState, type ProfileListState } from '../shared/profileListState';
import { ACTIVE_REFRESH_INTERVAL_MS, useReloadOnFocus } from '../shared/useReloadOnFocus';

// ViewModel for the Medicine Stock page (FR06): every medication's saved stock, grouped by
// refill status. The status is worked out from the saved values on every load, so an alert
// clears by itself once someone raises the quantity above the threshold.
export function useStockViewModel(profileId: string) {
  const { reloadKey, reload } = useReloadOnFocus({ onForeground: true, pollMs: ACTIVE_REFRESH_INTERVAL_MS });
  const [state, setState] = useState<ProfileListState<Medication> | null>(null);

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), medicationRepository.listMedications(profileId)])
      .then(([profile, loaded]) => {
        if (active) setState(loadedState(profileId, profile.name, loaded));
      })
      .catch((error) => {
        if (active) setState((previous) => failedState(previous, profileId, error));
      });
    return () => {
      active = false;
    };
  }, [profileId, reloadKey]);

  // only data loaded for the profile on screen is ever shown
  const current = state?.profileId === profileId ? state : null;
  const medications = current?.items ?? [];

  return {
    profileName: current?.profileName ?? '',
    medications,
    refillAlerts: medications.filter((m) => refillStatus(m) === 'refill_needed'),
    inStock: medications.filter((m) => refillStatus(m) === 'in_stock'),
    notRecorded: medications.filter((m) => refillStatus(m) === 'not_recorded'),
    loading: current === null,
    loadError: current?.loadError ?? '',
    refreshError: current?.refreshError ?? '',
    reload,
  };
}
