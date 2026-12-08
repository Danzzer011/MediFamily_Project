import { File } from 'expo-file-system';
import * as Print from 'expo-print';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { DATE_RANGES, filterSymptoms, averageSeverity, symptomFrequencies, type DateRange } from '../../models/symptomAnalytics';
import { buildReportHtml } from '../../models/symptomReport';
import { authRepository } from '../../repositories/authRepository';
import { pdfOpener, startPdfCopyMaintenance } from '../../services/pdfOpenWith';
import { shareReportPdf } from '../../services/reportPdfShare';
import { useSymptomList } from './useSymptomList';

// removes leftover copies at start and on sign-out, even if no document was ever opened
startPdfCopyMaintenance((listener) => authRepository.onAccountChange(listener));

// The doctor report page: pick a period, see what goes in, then share it as a PDF.
export function useDoctorReportViewModel(profileId: string) {
  const list = useSymptomList(profileId);
  const [range, setRange] = useState<DateRange>('30');
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState('');
  // false once the page is left, so a report still being made is not offered afterwards
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => {
      showing.current = false;
    };
  }, [profileId]);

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
      if (!pdfOpener || !(await pdfOpener.isAvailable())) {
        setShareError('Sharing is not available on this device.');
        return;
      }
      await shareReportPdf(
        {
          print: () => Print.printToFileAsync({ html }),
          readBytes: (uri) => new File(uri).bytes(),
          remove: (uri) => new File(uri).delete(),
          opener: pdfOpener,
        },
        () => showing.current,
      );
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
