import { useState } from 'react';

import { filterSymptoms, type DateRange, type SeverityBand } from '../../models/symptomAnalytics';
import { useSymptomList } from './useSymptomList';

// ViewModel for the symptom history page (FR10): search, filter and sort.
export function useSymptomsViewModel(profileId: string) {
  const list = useSymptomList(profileId);
  const [search, setSearch] = useState('');
  const [range, setRange] = useState<DateRange>('all');
  const [severity, setSeverity] = useState<SeverityBand>('all');
  const [oldestFirst, setOldestFirst] = useState(false);

  const zone = list.profile?.timeZone ?? 'UTC';
  const visible = filterSymptoms(list.symptoms, { search, range, severity, oldestFirst }, zone);

  function clearFilters() {
    setSearch('');
    setRange('all');
    setSeverity('all');
  }

  return {
    profile: list.profile,
    loading: list.loading,
    loadError: list.loadError,
    total: list.symptoms.length,
    visible,
    zone,
    search,
    setSearch,
    range,
    setRange,
    severity,
    setSeverity,
    oldestFirst,
    setOldestFirst,
    clearFilters,
  };
}
