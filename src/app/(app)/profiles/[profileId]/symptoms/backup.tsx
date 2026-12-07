import { useLocalSearchParams } from 'expo-router';
import DriveBackupScreen from '../../../../../views/symptoms/DriveBackupScreen';

export default function DriveBackup() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <DriveBackupScreen profileId={profileId} />;
}
