import { useLocalSearchParams } from 'expo-router';

import SymptomHistoryScreen from '../../../../../views/symptoms/SymptomHistoryScreen';

export default function Symptoms() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <SymptomHistoryScreen profileId={profileId} />;
}
