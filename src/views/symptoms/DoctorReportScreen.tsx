import { router, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import Button from '../../components/Button';
import ChoiceChip from '../../components/ChoiceChip';
import DemoDataNotice from '../../components/DemoDataNotice';
import ErrorBanner from '../../components/ErrorBanner';
import ErrorView from '../../components/ErrorView';
import LedgerList from '../../components/ledger/LedgerList';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import PageTitle from '../../components/ledger/PageTitle';
import SectionLabel from '../../components/ledger/SectionLabel';
import LoadingView from '../../components/LoadingView';
import { DATA_SOURCE } from '../../config/dataSource';
import { DATE_RANGES } from '../../models/symptomAnalytics';
import { useThemeColors } from '../../theme';
import { useDoctorReportViewModel } from '../../viewmodels/symptoms/useDoctorReportViewModel';

// Doctor report (FR10): a PDF of the recorded symptoms, shared from the phone.
export default function DoctorReportScreen({ profileId }: { profileId: string }) {
  const colors = useThemeColors();
  const vm = useDoctorReportViewModel(profileId);

  if (vm.loading) return <LoadingView message="Loading report…" />;
  if (vm.loadError || !vm.profile) {
    return <ErrorView message={vm.loadError} actionTitle="Back to profiles" onAction={() => router.dismissTo('/')} />;
  }

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: vm.profile.name }} />
      <PageTitle text="Doctor report" />
      <View style={styles.block}>
        <View accessibilityRole="radiogroup" style={styles.chips}>
          {DATE_RANGES.map((r) => (
            <ChoiceChip key={r.value} label={r.label} selected={vm.range === r.value} onPress={() => vm.setRange(r.value)} />
          ))}
        </View>
        <Text style={[styles.text, { color: colors.text }]}>
          {vm.total === 0
            ? 'No symptoms were recorded in this period.'
            : `${vm.total} ${vm.total === 1 ? 'entry' : 'entries'}, average severity ${vm.average} of 10.`}
        </Text>
      </View>

      {vm.total > 0 ? (
        <>
          <SectionLabel label="In the report" count={vm.frequencies.length} />
          <LedgerList>
            {vm.frequencies.map((f) => (
              <View key={f.name} style={styles.row}>
                <Text style={[styles.name, { color: colors.text }]}>{f.name}</Text>
                <Text style={[styles.text, { color: colors.textMuted }]}>{`${f.count}×, average ${f.averageSeverity}/10`}</Text>
              </View>
            ))}
          </LedgerList>
        </>
      ) : null}

      <View style={[styles.block, styles.actions]}>
        {vm.shareError ? <ErrorBanner message={vm.shareError} /> : null}
        <Text style={[styles.text, { color: colors.textMuted }]}>
          The PDF contains health notes. Share it only with people you trust.
          {vm.canShare ? '' : ' Creating the PDF works in the phone app, not in the browser.'}
        </Text>
        <Button title="Share as PDF" onPress={vm.share} loading={vm.sharing} disabled={!vm.canShare || vm.total === 0} />
      </View>

      <View style={styles.block}>
        <DemoDataNotice dataSource={DATA_SOURCE} />
      </View>
    </LedgerScreen>
  );
}

const styles = StyleSheet.create({
  block: { paddingHorizontal: 16, gap: 10 },
  actions: { paddingVertical: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 16 },
  name: { flex: 1, fontSize: 17, fontWeight: '700' },
  text: { fontSize: 15, lineHeight: 21 },
});
