import { useLocalSearchParams } from 'expo-router';

import DoctorReportScreen from '../../../../../views/symptoms/DoctorReportScreen';

export default function DoctorReport() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <DoctorReportScreen profileId={profileId} />;
}
