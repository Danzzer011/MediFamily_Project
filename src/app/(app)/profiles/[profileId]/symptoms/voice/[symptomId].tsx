import { useLocalSearchParams } from 'expo-router';
import { Platform, Text } from 'react-native';
import VoiceDiaryScreen from '../../../../../../views/symptoms/VoiceDiaryScreen';

export default function VoiceDiary() {
  const { profileId, symptomId } = useLocalSearchParams<{ profileId: string; symptomId: string }>();
  if (Platform.OS === 'web') return <Text>Voice diary is available in the Android or iOS app.</Text>;
  return <VoiceDiaryScreen profileId={profileId} symptomId={symptomId} />;
}
