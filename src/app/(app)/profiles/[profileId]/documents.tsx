import { useLocalSearchParams } from 'expo-router';

import DocumentsScreen from '../../../../views/documents/DocumentsScreen';

// /profiles/<profileId>/documents opens the list; ?documentId=<id> opens that document directly.
export default function Documents() {
  const { profileId, documentId } = useLocalSearchParams<{ profileId: string; documentId?: string }>();
  return <DocumentsScreen profileId={profileId} documentId={typeof documentId === 'string' && documentId ? documentId : undefined} />;
}
