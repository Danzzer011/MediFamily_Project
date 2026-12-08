import { useLocalSearchParams } from 'expo-router';

import SymptomFormScreen from '../../../../../views/symptoms/SymptomFormScreen';

export default function NewSymptom() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <SymptomFormScreen profileId={profileId} />;
}
