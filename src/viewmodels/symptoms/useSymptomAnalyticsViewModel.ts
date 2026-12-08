import { useState } from 'react';

import { averageSeverity, dailySeverity, filterSymptoms, symptomFrequencies, type DateRange } from '../../models/symptomAnalytics';
import { useSymptomList } from './useSymptomList';

const TOP_SYMPTOMS = 5;

// ViewModel for the symptom analytics page (FR10). It only counts and averages what the user entered.
export function useSymptomAnalyticsViewModel(profileId: string) {
  const list = useSymptomList(profileId);
  const [range, setRange] = useState<DateRange>('30');

  const zone = list.profile?.timeZone ?? 'UTC';
  const inRange = filterSymptoms(list.symptoms, { range }, zone);

  return {
    profile: list.profile,
    loading: list.loading,
    loadError: list.loadError,
    range,
    setRange,
    entries: inRange.length,
    average: averageSeverity(inRange),
    frequencies: symptomFrequencies(inRange).slice(0, TOP_SYMPTOMS),
    daily: dailySeverity(inRange, zone),
  };
}
