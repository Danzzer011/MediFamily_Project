import { StyleSheet, Text } from 'react-native';

import type { DataSource } from '../config/dataSource';
import { useThemeColors } from '../theme';

// A small grey note on pages that still use Phase 1 demo data instead of the cloud.
// `dataSource` is where this page's data comes from. Pages already moved to Supabase pass
// DATA_SOURCE, so the note only shows in demo mode; pages not moved yet leave it out and
// keep the note, because their data is still demo data even in Supabase mode.
export default function DemoDataNotice({ dataSource = 'demo' }: { dataSource?: DataSource }) {
  const colors = useThemeColors();
  if (dataSource !== 'demo') return null;

  return (
    <Text style={[styles.notice, { backgroundColor: colors.notice, color: colors.onNotice }]}>
      Demo data — changes are not saved to the cloud and reset when the app reloads.
    </Text>
  );
}

const styles = StyleSheet.create({
  notice: { fontSize: 13, textAlign: 'center', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 16 },
});
