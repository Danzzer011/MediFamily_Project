import { router, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import ChoiceChip from '../../components/ChoiceChip';
import DemoDataNotice from '../../components/DemoDataNotice';
import ErrorView from '../../components/ErrorView';
import LedgerList from '../../components/ledger/LedgerList';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import LineChart from '../../components/ledger/LineChart';
import PageTitle from '../../components/ledger/PageTitle';
import SectionLabel from '../../components/ledger/SectionLabel';
import LoadingView from '../../components/LoadingView';
import { DATA_SOURCE } from '../../config/dataSource';
import { datePartsIso } from '../../models/dateTime';
import { DATE_RANGES } from '../../models/symptomAnalytics';
import { capitalize } from '../../models/text';
import { useThemeColors } from '../../theme';
import { useSymptomAnalyticsViewModel } from '../../viewmodels/symptoms/useSymptomAnalyticsViewModel';

// Symptom analytics (FR10): counts, average severity and a chart. No diagnosis or advice.
export default function SymptomAnalyticsScreen({ profileId }: { profileId: string }) {
  const colors = useThemeColors();
  const vm = useSymptomAnalyticsViewModel(profileId);

  if (vm.loading) return <LoadingView message="Loading analytics…" />;
  if (vm.loadError || !vm.profile) {
    return <ErrorView message={vm.loadError} actionTitle="Back to profiles" onAction={() => router.dismissTo('/')} />;
  }

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: vm.profile.name }} />
      <PageTitle text="Symptom analytics" />
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {DATE_RANGES.map((r) => (
          <ChoiceChip key={r.value} label={r.label} selected={vm.range === r.value} onPress={() => vm.setRange(r.value)} />
        ))}
      </View>

      {vm.entries === 0 ? (
        <Text style={[styles.empty, { color: colors.textMuted }]}>No symptoms recorded in this period.</Text>
      ) : (
        <>
          <View style={styles.stats}>
            <Stat label="Entries" value={String(vm.entries)} />
            <Stat label="Average severity" value={`${vm.average}/10`} />
          </View>

          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.cardTitle, { color: colors.text }]}>Average severity per day</Text>
            <LineChart
              labels={vm.daily.map((d) => {
                const p = datePartsIso(d.date);
                return `${Number(p.day)} ${capitalize(p.month.toLowerCase())}`;
              })}
              series={[{ name: 'Severity', values: vm.daily.map((d) => d.value) }]}
            />
            <Text style={[styles.hint, { color: colors.textMuted }]}>Shows up to the last 7 days that have entries.</Text>
          </View>

          <SectionLabel label="Most frequent" />
          <LedgerList>
            {vm.frequencies.map((f) => (
              <View key={f.name} style={styles.row}>
                <View style={styles.rowBody}>
                  <Text style={[styles.name, { color: colors.text }]}>{f.name}</Text>
                  <Text style={[styles.hint, { color: colors.textMuted }]}>{`Average severity ${f.averageSeverity}/10`}</Text>
                </View>
                <Text style={[styles.count, { color: colors.text }]}>{`${f.count}×`}</Text>
              </View>
            ))}
          </LedgerList>
        </>
      )}

      <View style={styles.demoNotice}>
        <DemoDataNotice dataSource={DATA_SOURCE} />
      </View>
    </LedgerScreen>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  const colors = useThemeColors();
  return (
    <View style={[styles.stat, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={[styles.statLabel, { color: colors.textMuted }]}>{label}</Text>
      <Text style={[styles.statValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
  empty: { paddingHorizontal: 16, paddingTop: 20, fontSize: 16, lineHeight: 22 },
  stats: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 14 },
  stat: { flex: 1, borderWidth: 1, borderRadius: 14, padding: 12, gap: 2 },
  statLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' },
  statValue: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  card: { marginHorizontal: 16, marginTop: 12, borderWidth: 1, borderRadius: 16, padding: 14, gap: 6 },
  cardTitle: { fontSize: 14, fontWeight: '700' },
  hint: { fontSize: 13, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 16 },
  rowBody: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, fontWeight: '700' },
  count: { fontSize: 20, fontWeight: '700' },
  demoNotice: { paddingHorizontal: 16, paddingTop: 20 },
});
