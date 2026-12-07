import { router, Stack } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import Button from '../../components/Button';
import ChoiceChip from '../../components/ChoiceChip';
import ConfirmDialog from '../../components/ConfirmDialog';
import ErrorBanner from '../../components/ErrorBanner';
import ErrorView from '../../components/ErrorView';
import DateField from '../../components/ledger/DateField';
import LedgerField from '../../components/ledger/LedgerField';
import LedgerScreen from '../../components/ledger/LedgerScreen';
import PageTitle from '../../components/ledger/PageTitle';
import LoadingView from '../../components/LoadingView';
import { BODY_AREA_LABELS, BODY_AREAS, MAX_SEVERITY, MAX_SYMPTOM_NAME_LENGTH, MAX_SYMPTOM_NOTES_LENGTH } from '../../models/Symptom';
import { useThemeColors } from '../../theme';
import { useSymptomFormViewModel } from '../../viewmodels/symptoms/useSymptomFormViewModel';

const SEVERITIES = Array.from({ length: MAX_SEVERITY }, (_, i) => i + 1);

// Add or edit one symptom entry (FR10), with delete after confirmation.
export default function SymptomFormScreen({ profileId, symptomId }: { profileId: string; symptomId?: string }) {
  const colors = useThemeColors();
  const vm = useSymptomFormViewModel(profileId, symptomId);

  // back to the history; if the page was opened directly there is nothing to go back to
  const close = () => router.dismissTo(`/profiles/${profileId}/symptoms`);

  async function save() {
    if (await vm.save()) close();
  }
  async function remove() {
    if (await vm.confirmDelete()) close();
  }

  if (vm.loading) return <LoadingView message="Loading…" />;
  if (vm.loadError || !vm.profile) {
    return <ErrorView message={vm.loadError} actionTitle="Back to symptoms" onAction={close} />;
  }
  const { values, errors } = vm;

  return (
    <LedgerScreen>
      <Stack.Screen options={{ title: vm.profile.name }} />
      <PageTitle text={symptomId ? 'Edit symptom' : 'New symptom'} />
      {vm.formError ? <ErrorBanner message={vm.formError} /> : null}
      {vm.stale ? (
        <View style={styles.reload}>
          <Button title="Reload the latest version" variant="secondary" onPress={vm.reload} />
        </View>
      ) : null}

      <View style={styles.form}>
        <LedgerField
          label="Symptom"
          tag="Required"
          value={values.name}
          onChangeText={(text) => vm.change('name', text)}
          error={errors.name}
          placeholder="e.g. Headache"
          maxLength={MAX_SYMPTOM_NAME_LENGTH}
        />

        <View style={styles.block}>
          <Text style={[styles.label, { color: colors.text }]}>Severity (1 is slight, 10 is the worst)</Text>
          <View accessibilityRole="radiogroup" style={styles.chips}>
            {SEVERITIES.map((n) => (
              <ChoiceChip key={n} label={String(n)} selected={values.severity === n} onPress={() => vm.change('severity', n)} />
            ))}
          </View>
          {errors.severity ? <Text style={[styles.error, { color: colors.danger }]}>{errors.severity}</Text> : null}
        </View>

        <View style={styles.block}>
          <Text style={[styles.label, { color: colors.text }]}>Where on the body (optional)</Text>
          <View accessibilityRole="radiogroup" style={styles.chips}>
            <ChoiceChip label="Nowhere in particular" selected={values.bodyArea === null} onPress={() => vm.change('bodyArea', null)} />
            {BODY_AREAS.map((area) => (
              <ChoiceChip key={area} label={BODY_AREA_LABELS[area]} selected={values.bodyArea === area} onPress={() => vm.change('bodyArea', area)} />
            ))}
          </View>
        </View>

        <DateField label="Date" tag="Required" value={values.date} onChangeText={(text) => vm.change('date', text)} error={errors.date} />
        <LedgerField
          label="Time it started"
          tag="Required"
          mono
          value={values.time}
          onChangeText={(text) => vm.change('time', text)}
          error={errors.time}
          placeholder="18:30"
          keyboardType="numbers-and-punctuation"
        />
        <LedgerField
          label="Duration in minutes"
          tag="Required"
          value={values.duration}
          onChangeText={(text) => vm.change('duration', text)}
          error={errors.duration}
          placeholder="45"
          keyboardType="number-pad"
        />
        <LedgerField
          label="Notes"
          tag="Optional"
          value={values.notes}
          onChangeText={(text) => vm.change('notes', text)}
          error={errors.notes}
          multiline
          maxLength={MAX_SYMPTOM_NOTES_LENGTH}
        />
      </View>

      <View style={[styles.dock, { borderColor: colors.border }]}>
        {vm.existing ? <Button title="Voice diary" variant="secondary" onPress={() => router.push(`/profiles/${profileId}/symptoms/voice/${vm.existing!.id}`)} /> : null}
        <Button title={symptomId ? 'Save changes' : 'Save symptom'} loading={vm.saving} onPress={save} />
        {vm.existing ? <Button title="Delete symptom" variant="danger" disabled={vm.saving} onPress={vm.askToDelete} /> : null}
      </View>

      <ConfirmDialog
        visible={vm.confirmingDelete}
        title="Delete this symptom entry?"
        message={`"${vm.existing?.name ?? ''}" will be deleted for ${vm.profile.name}. This cannot be undone.`}
        confirmTitle="Delete"
        destructive
        loading={vm.deleting}
        error={vm.deleteError}
        onConfirm={remove}
        onCancel={vm.cancelDelete}
      />
    </LedgerScreen>
  );
}

const styles = StyleSheet.create({
  reload: { paddingHorizontal: 16, paddingBottom: 12 },
  form: { paddingHorizontal: 16, gap: 14 },
  block: { gap: 6 },
  label: { fontSize: 15, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  error: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  dock: { marginTop: 20, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, gap: 16 },
});
