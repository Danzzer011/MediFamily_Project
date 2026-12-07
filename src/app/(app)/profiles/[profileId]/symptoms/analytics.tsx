import { useLocalSearchParams } from 'expo-router';

import SymptomAnalyticsScreen from '../../../../../views/symptoms/SymptomAnalyticsScreen';

export default function SymptomAnalytics() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <SymptomAnalyticsScreen profileId={profileId} />;
}
