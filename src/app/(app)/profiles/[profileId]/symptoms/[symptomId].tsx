import { useLocalSearchParams } from 'expo-router';

import SymptomFormScreen from '../../../../../views/symptoms/SymptomFormScreen';

export default function EditSymptom() {
  const { profileId, symptomId } = useLocalSearchParams<{ profileId: string; symptomId: string }>();
  return <SymptomFormScreen profileId={profileId} symptomId={symptomId} />;
}
