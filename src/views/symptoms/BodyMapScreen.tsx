import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import ChoiceChip from '../../components/ChoiceChip';
import DemoDataNotice from '../../components/DemoDataNotice';
import ErrorView from '../../components/ErrorView';
import LedgerList from '../../components/ledger/LedgerList';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import MenuRow from '../../components/ledger/MenuRow';
import PageTitle from '../../components/ledger/PageTitle';
import SectionLabel from '../../components/ledger/SectionLabel';
import Segmented from '../../components/ledger/Segmented';
import LoadingView from '../../components/LoadingView';
import { DATA_SOURCE } from '../../config/dataSource';
import { BODY_AREA_LABELS, BODY_AREAS, type BodyArea } from '../../models/Symptom';
import { areaCounts, DATE_RANGES, filterSymptoms, type DateRange } from '../../models/symptomAnalytics';
import { useThemeColors } from '../../theme';
import { useSymptomList } from '../../viewmodels/symptoms/useSymptomList';
import BodyFigure, { type BodySide } from './BodyFigure';

const SIDES = [
  { value: 'front', label: 'Front' },
  { value: 'back', label: 'Back' },
] as const;

// Body map (FR10): where symptoms were felt in a period. Tapping an area opens its entries.
export default function BodyMapScreen({ profileId }: { profileId: string }) {
  const colors = useThemeColors();
  const { profile, symptoms, loading, loadError } = useSymptomList(profileId);
  const [range, setRange] = useState<DateRange>('30');
  const [side, setSide] = useState<BodySide>('front');

  if (loading) return <LoadingView message="Loading body map…" />;
  if (loadError || !profile) {
    return <ErrorView message={loadError} actionTitle="Back to profiles" onAction={() => router.dismissTo('/')} />;
  }

  const counts = areaCounts(filterSymptoms(symptoms, { range }, profile.timeZone));
  const recorded = BODY_AREAS.filter((area) => counts[area] > 0).sort((a, b) => counts[b] - counts[a]);
  const open = (area: BodyArea) => router.push(`/profiles/${profileId}/symptoms/area/${area}`);

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: profile.name }} />
      <PageTitle text="Body map" />
      <View style={styles.controls}>
        <View accessibilityRole="radiogroup" style={styles.chips}>
          {DATE_RANGES.map((r) => (
            <ChoiceChip key={r.value} label={r.label} selected={range === r.value} onPress={() => setRange(r.value)} />
          ))}
        </View>
        <Segmented options={SIDES} selected={side} onSelect={setSide} />
      </View>

      <BodyFigure side={side} counts={counts} onPress={open} />

      <SectionLabel label="Areas with entries" count={recorded.length} />
      {recorded.length > 0 ? (
        <LedgerList>
          {recorded.map((area) => (
            <MenuRow
              key={area}
              title={BODY_AREA_LABELS[area]}
              description={counts[area] === 1 ? '1 entry' : `${counts[area]} entries`}
              onPress={() => open(area)}
            />
          ))}
        </LedgerList>
      ) : (
        <Text style={[styles.empty, { color: colors.textMuted }]}>No symptoms with a body area in this period.</Text>
      )}

      <View style={styles.demoNotice}>
        <DemoDataNotice dataSource={DATA_SOURCE} />
      </View>
    </LedgerScreen>
  );
}

const styles = StyleSheet.create({
  controls: { paddingHorizontal: 16, gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  empty: { paddingHorizontal: 16, paddingTop: 8, fontSize: 16, lineHeight: 22 },
  demoNotice: { paddingHorizontal: 16, paddingTop: 20 },
});
