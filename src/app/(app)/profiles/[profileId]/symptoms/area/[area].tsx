import { useLocalSearchParams } from 'expo-router';

import BodyAreaScreen from '../../../../../../views/symptoms/BodyAreaScreen';

export default function BodyAreaPage() {
  const { profileId, area } = useLocalSearchParams<{ profileId: string; area: string }>();
  return <BodyAreaScreen profileId={profileId} area={area} />;
}
