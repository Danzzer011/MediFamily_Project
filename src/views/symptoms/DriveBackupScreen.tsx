import { router, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import Button from '../../components/Button';
import ErrorBanner from '../../components/ErrorBanner';
import ErrorView from '../../components/ErrorView';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import PageTitle from '../../components/ledger/PageTitle';
import LoadingView from '../../components/LoadingView';
import { useThemeColors } from '../../theme';
import { useDriveBackupViewModel } from '../../viewmodels/symptoms/useDriveBackupViewModel';

export default function DriveBackupScreen({ profileId }: { profileId: string }) {
  const vm = useDriveBackupViewModel(profileId);
  const colors = useThemeColors();
  if (vm.loading) return <LoadingView message="Loading diary…" />;
  if (vm.loadError || !vm.profile) return <ErrorView message={vm.loadError} actionTitle="Back to symptoms" onAction={() => router.dismissTo(`/profiles/${profileId}/symptoms`)} />;
  return <LedgerScreen>
    <Stack.Screen options={{ title: vm.profile.name }} />
    <PageTitle text="Back up to Google Drive" />
    <View style={styles.content}>
      <Text style={{ color: colors.text }}>Save {vm.profile.name}&apos;s entire symptom diary ({vm.symptoms.length} entries) as a JSON file in your Google Drive. This includes symptom names, dates, severity, duration, body areas and written notes. Voice recordings are kept separately and are not included.</Text>
      <Text style={{ color: colors.text }}>Each backup creates a new file in the Google account you select. Anyone you share that file with can read it. MediFamily requests access to files created by this app.</Text>
      {vm.setupMessage ? <ErrorBanner message={vm.setupMessage} /> : null}
      {vm.error ? <ErrorBanner message={vm.error} /> : null}
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{vm.message}</Text>
      <Button title="Sign in and back up to Google Drive" loading={vm.busy} disabled={!!vm.setupMessage} onPress={vm.backup} />
    </View>
  </LedgerScreen>;
}
const styles = StyleSheet.create({ content: { paddingHorizontal: 16, gap: 16 } });
