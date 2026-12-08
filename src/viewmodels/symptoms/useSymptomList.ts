import { useEffect, useState } from 'react';

import { toAppError } from '../../models/errors';
import type { FamilyProfile } from '../../models/FamilyProfile';
import type { Symptom } from '../../models/Symptom';
import { profileRepository } from '../../repositories/profileRepository';
import { symptomRepository } from '../../repositories/symptomRepository';
import { useReloadOnFocus } from '../shared/useReloadOnFocus';

// Loads the profile and its symptom entries, again each time the page comes back into view.
// Shared by the history and analytics pages.
export function useSymptomList(profileId: string) {
  const { reloadKey } = useReloadOnFocus();
  const [profile, setProfile] = useState<FamilyProfile | null>(null);
  const [symptoms, setSymptoms] = useState<Symptom[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (reloadKey === 0) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), symptomRepository.list(profileId)])
      .then(([loadedProfile, loadedList]) => {
        if (!active) return;
        setLoadError('');
        setProfile(loadedProfile);
        setSymptoms(loadedList);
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

  return { profile, symptoms, loading, loadError };
}
