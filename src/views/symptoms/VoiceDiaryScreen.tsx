import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Button from '../../components/Button';
import ConfirmDialog from '../../components/ConfirmDialog';
import ErrorBanner from '../../components/ErrorBanner';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import PageTitle from '../../components/ledger/PageTitle';
import { useThemeColors } from '../../theme';
import { useVoiceDiaryViewModel } from '../../viewmodels/symptoms/useVoiceDiaryViewModel';

export default function VoiceDiaryScreen({ profileId, symptomId }: { profileId: string; symptomId: string }) {
  const vm = useVoiceDiaryViewModel(profileId, symptomId);
  const colors = useThemeColors();
  const [confirming, setConfirming] = useState(false);
  const disabled = vm.loading || vm.busy || vm.phase !== 'ready';
  return <LedgerScreen>
    <PageTitle text="Voice diary" />
    <View style={styles.content}>
      <Text style={{ color: colors.text }}>One private voice note for this saved symptom, up to 2 minutes. Re-record replaces it after saving. Leaving or backgrounding discards an unfinished recording.</Text>
      {vm.error ? <ErrorBanner message={vm.error} /> : null}
      <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{vm.phase === 'recording' ? `Recording: ${vm.seconds}s / 120s` : vm.phase === 'saving' ? 'Saving…' : vm.note ? 'Voice note saved.' : 'No voice note saved.'}</Text>
      {vm.phase === 'recording' ? <Button title="Stop and save" onPress={vm.stop} /> :
        <Button title={vm.note ? 'Re-record voice note' : 'Record voice note'} disabled={disabled} onPress={vm.start} />}
      {vm.note ? <>
        <Button title={vm.playing ? 'Pause' : 'Play voice note'} variant="secondary" disabled={disabled} onPress={vm.play} />
        <Button title="Delete voice note" variant="danger" disabled={disabled} onPress={() => setConfirming(true)} />
      </> : null}
    </View>
    <ConfirmDialog
      visible={confirming}
      title="Delete voice note?"
      message="The recording is deleted for good. The symptom entry stays."
      confirmTitle="Delete"
      destructive
      loading={vm.busy}
      onConfirm={async () => { await vm.remove(); setConfirming(false); }}
      onCancel={() => setConfirming(false)}
    />
  </LedgerScreen>;
}
const styles = StyleSheet.create({ content: { paddingHorizontal: 16, gap: 16 } });
