import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { Platform } from 'react-native';

import { DATE_RANGES, filterSymptoms, averageSeverity, symptomFrequencies, type DateRange } from '../../models/symptomAnalytics';
import { buildReportHtml } from '../../models/symptomReport';
import { useSymptomList } from './useSymptomList';

// The doctor report page: pick a period, see what goes in, then share it as a PDF.
export function useDoctorReportViewModel(profileId: string) {
  const list = useSymptomList(profileId);
  const [range, setRange] = useState<DateRange>('30');
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState('');

  const zone = list.profile?.timeZone ?? 'UTC';
  const included = filterSymptoms(list.symptoms, { range }, zone);

  // On the web, expo-print can only print the current page, so the PDF is made on phones only.
  const canShare = Platform.OS !== 'web';

  async function share() {
    if (!list.profile || sharing) return;
    setSharing(true);
    setShareError('');
    try {
      const html = buildReportHtml(included, {
        profileName: list.profile.name,
        periodLabel: DATE_RANGES.find((r) => r.value === range)?.label ?? range,
        timeZone: zone,
        createdAt: new Date().toISOString(),
      });
      if (!(await Sharing.isAvailableAsync())) {
        setShareError('Sharing is not available on this device.');
        return;
      }
      const { uri } = await Print.printToFileAsync({ html });
      await Sharing.shareAsync(uri, { UTI: '.pdf', mimeType: 'application/pdf' });
    } catch {
      setShareError('The report could not be created. Please try again.');
    } finally {
      setSharing(false);
    }
  }

  return {
    ...list,
    range,
    setRange,
    total: included.length,
    average: averageSeverity(included),
    frequencies: symptomFrequencies(included),
    canShare,
    sharing,
    shareError,
    share,
  };
}
