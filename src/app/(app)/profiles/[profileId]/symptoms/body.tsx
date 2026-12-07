import { useLocalSearchParams } from 'expo-router';

import BodyMapScreen from '../../../../../views/symptoms/BodyMapScreen';

export default function BodyMap() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <BodyMapScreen profileId={profileId} />;
}
