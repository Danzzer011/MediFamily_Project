import { router, Stack } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import Button from '../../components/Button';
import ChoiceChip from '../../components/ChoiceChip';
import DemoDataNotice from '../../components/DemoDataNotice';
import ErrorView from '../../components/ErrorView';
import DateColumn from '../../components/ledger/DateColumn';
import Icon from '../../components/ledger/Icon';
import LedgerField from '../../components/ledger/LedgerField';
import LedgerList from '../../components/ledger/LedgerList';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import PageTitle from '../../components/ledger/PageTitle';
import SectionLabel from '../../components/ledger/SectionLabel';
import LoadingView from '../../components/LoadingView';
import { DATA_SOURCE } from '../../config/dataSource';
import { dayParts } from '../../models/dateTime';
import { formatDuration, type Symptom } from '../../models/Symptom';
import { DATE_RANGES, SEVERITY_BANDS } from '../../models/symptomAnalytics';
import { useThemeColors } from '../../theme';
import { useSymptomsViewModel } from '../../viewmodels/symptoms/useSymptomsViewModel';

// Symptom history (FR10): the selected profile's entries with search, filters and sorting.
export default function SymptomHistoryScreen({ profileId }: { profileId: string }) {
  const colors = useThemeColors();
  const vm = useSymptomsViewModel(profileId);
  const base = `/profiles/${profileId}/symptoms` as const;
  const add = () => router.push(`${base}/new`);

  if (vm.loading) return <LoadingView message="Loading symptoms…" />;
  if (vm.loadError || !vm.profile) {
    return <ErrorView message={vm.loadError} actionTitle="Back to profiles" onAction={() => router.dismissTo('/')} />;
  }
  const profile = vm.profile;

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: 'Symptoms', headerTitle: profile.name }} />
      <PageTitle text="Symptoms" />

      {vm.total === 0 ? (
        <View style={styles.empty}>
          <Text accessibilityRole="header" style={[styles.emptyTitle, { color: colors.text }]}>{`No symptoms recorded for ${profile.name} yet.`}</Text>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>Record what was felt, how strong it was and how long it lasted.</Text>
          <Button title="Add the first symptom" onPress={add} />
        </View>
      ) : (
        <>
          <View style={styles.filters}>
            <LedgerField label="Search by name" value={vm.search} onChangeText={vm.setSearch} placeholder="e.g. headache" />
            <Text style={[styles.label, { color: colors.textMuted }]}>When</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {DATE_RANGES.map((r) => (
                <ChoiceChip key={r.value} label={r.label} selected={vm.range === r.value} onPress={() => vm.setRange(r.value)} />
              ))}
            </View>
            <Text style={[styles.label, { color: colors.textMuted }]}>Severity</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {SEVERITY_BANDS.map((b) => (
                <ChoiceChip key={b.value} label={b.label} selected={vm.severity === b.value} onPress={() => vm.setSeverity(b.value)} />
              ))}
            </View>
            <Text style={[styles.label, { color: colors.textMuted }]}>Order</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              <ChoiceChip label="Newest first" selected={!vm.oldestFirst} onPress={() => vm.setOldestFirst(false)} />
              <ChoiceChip label="Oldest first" selected={vm.oldestFirst} onPress={() => vm.setOldestFirst(true)} />
            </View>
          </View>

          <SectionLabel label="Entries" count={vm.visible.length} />
          {vm.visible.length > 0 ? (
            <LedgerList>
              {vm.visible.map((s) => (
                <SymptomRow key={s.id} symptom={s} zone={vm.zone} onOpen={() => router.push(`${base}/${s.id}`)} />
              ))}
            </LedgerList>
          ) : (
            <View style={styles.none}>
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>No entries match these filters.</Text>
              <Button title="Clear filters" variant="secondary" onPress={vm.clearFilters} />
            </View>
          )}

          <View style={[styles.dock, { borderColor: colors.border }]}>
            <Button title="Add symptom" onPress={add} />
            <Button title="View analytics" variant="secondary" onPress={() => router.push(`${base}/analytics`)} />
            <Button title="Body map" variant="secondary" onPress={() => router.push(`${base}/body`)} />
            <Button title="Doctor report" variant="secondary" onPress={() => router.push(`${base}/report`)} />
          </View>
        </>
      )}

      <View style={styles.demoNotice}>
        <Button title="Back up to Google Drive" variant="secondary" onPress={() => router.push(`${base}/backup`)} />
        <DemoDataNotice dataSource={DATA_SOURCE} />
      </View>
    </LedgerScreen>
  );
}

// One entry: date and time, the name with its duration, then the severity out of 10.
function SymptomRow({ symptom: s, zone, onOpen }: { symptom: Symptom; zone: string; onOpen: () => void }) {
  const colors = useThemeColors();
  const p = dayParts(s.startedAt, zone);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Edit ${s.name}, severity ${s.severity} of 10, ${p.day} ${p.month}`}
      onPress={onOpen}
      style={styles.row}>
      <DateColumn top={`${p.day} ${p.month}`} bottom={p.time} />
      <View style={styles.rowBody}>
        <Text style={[styles.name, { color: colors.text }]}>{s.name}</Text>
        <Text style={[styles.detail, { color: colors.textMuted }]} numberOfLines={1}>
          {s.notes ? `${formatDuration(s.durationMinutes)} · ${s.notes}` : formatDuration(s.durationMinutes)}
        </Text>
      </View>
      <Text style={[styles.severity, { color: colors.text }]}>
        {s.severity}
        <Text style={[styles.detail, { color: colors.textMuted }]}>/10</Text>
      </Text>
      <Icon name="next" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filters: { paddingHorizontal: 16, gap: 8 },
  label: { fontSize: 13, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 16 },
  rowBody: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, fontWeight: '700' },
  detail: { fontSize: 14, fontWeight: '400' },
  severity: { fontSize: 22, fontWeight: '700' },
  none: { paddingHorizontal: 16, paddingTop: 8, gap: 10 },
  dock: { marginTop: 20, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, gap: 10 },
  demoNotice: { paddingHorizontal: 16, paddingTop: 20 },
  empty: { paddingHorizontal: 16, paddingTop: 24, gap: 8 },
  emptyTitle: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  emptyText: { fontSize: 16, lineHeight: 22 },
});
