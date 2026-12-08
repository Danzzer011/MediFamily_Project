import { router, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import DemoDataNotice from '../../components/DemoDataNotice';
import ErrorView from '../../components/ErrorView';
import LedgerList from '../../components/ledger/LedgerList';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import MenuRow from '../../components/ledger/MenuRow';
import PageTitle from '../../components/ledger/PageTitle';
import SectionLabel from '../../components/ledger/SectionLabel';
import LoadingView from '../../components/LoadingView';
import { DATA_SOURCE } from '../../config/dataSource';
import { dayParts } from '../../models/dateTime';
import { BODY_AREA_LABELS, formatDuration, isBodyArea } from '../../models/Symptom';
import { averageSeverity, filterSymptoms } from '../../models/symptomAnalytics';
import { useThemeColors } from '../../theme';
import { useSymptomList } from '../../viewmodels/symptoms/useSymptomList';

// Every entry recorded for one body area, newest first (FR10).
export default function BodyAreaScreen({ profileId, area }: { profileId: string; area: string }) {
  const colors = useThemeColors();
  const { profile, symptoms, loading, loadError } = useSymptomList(profileId);

  if (loading) return <LoadingView message="Loading entries…" />;
  if (loadError || !profile || !isBodyArea(area)) {
    return <ErrorView message={loadError || 'That body area does not exist.'} actionTitle="Back to profiles" onAction={() => router.dismissTo('/')} />;
  }

  const entries = filterSymptoms(symptoms.filter((s) => s.bodyArea === area), {}, profile.timeZone);
  const average = averageSeverity(entries);

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: profile.name }} />
      <PageTitle text={BODY_AREA_LABELS[area]} />
      {average !== null ? <Text style={[styles.text, { color: colors.textMuted }]}>{`Average severity ${average} of 10`}</Text> : null}

      <SectionLabel label="Entries" count={entries.length} />
      {entries.length > 0 ? (
        <LedgerList>
          {entries.map((s) => {
            const p = dayParts(s.startedAt, profile.timeZone);
            return (
              <MenuRow
                key={s.id}
                title={`${s.name}, ${s.severity}/10`}
                description={`${p.day} ${p.month} ${p.year} at ${p.time}, ${formatDuration(s.durationMinutes)}`}
                onPress={() => router.push(`/profiles/${profileId}/symptoms/${s.id}`)}
              />
            );
          })}
        </LedgerList>
      ) : (
        <Text style={[styles.text, { color: colors.textMuted }]}>Nothing recorded for this area yet.</Text>
      )}

      <View style={styles.demoNotice}>
        <DemoDataNotice dataSource={DATA_SOURCE} />
      </View>
    </LedgerScreen>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: 16, paddingTop: 4, fontSize: 16, lineHeight: 22 },
  demoNotice: { paddingHorizontal: 16, paddingTop: 20 },
});
