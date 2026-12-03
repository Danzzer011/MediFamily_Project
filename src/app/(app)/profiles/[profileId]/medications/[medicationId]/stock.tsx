import { useLocalSearchParams } from 'expo-router';

import StockFormScreen from '../../../../../../views/stock/StockFormScreen';

export default function MedicationStock() {
  const { profileId, medicationId } = useLocalSearchParams<{ profileId: string; medicationId: string }>();
  return <StockFormScreen profileId={profileId} medicationId={medicationId} />;
}
