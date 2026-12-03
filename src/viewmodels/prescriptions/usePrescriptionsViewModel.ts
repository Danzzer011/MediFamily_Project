import { useEffect, useState } from 'react';

import type { Prescription } from '../../models/Prescription';
import { prescriptionRepository } from '../../repositories/prescriptionRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { failedState, loadedState, type ProfileListState } from '../shared/profileListState';
import { ACTIVE_REFRESH_INTERVAL_MS, useReloadOnFocus } from '../shared/useReloadOnFocus';

// ViewModel for a profile's prescription list (FR04), newest visit first. Refreshes on focus,
// on return to the foreground and every 30 seconds while the page is open.
export function usePrescriptionsViewModel(profileId: string) {
  const { reloadKey, reload } = useReloadOnFocus({ onForeground: true, pollMs: ACTIVE_REFRESH_INTERVAL_MS });
  const [state, setState] = useState<ProfileListState<Prescription> | null>(null);

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), prescriptionRepository.listPrescriptions(profileId)])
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
  return {
    profileName: current?.profileName ?? '',
    prescriptions: current?.items ?? [],
    loading: current === null,
    loadError: current?.loadError ?? '',
    refreshError: current?.refreshError ?? '',
    reload,
  };
}
