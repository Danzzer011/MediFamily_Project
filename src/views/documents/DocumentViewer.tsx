import { Image } from 'expo-image';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import Button from '../../components/Button';
import Icon from '../../components/ledger/Icon';
import { isPdf, type MedicalDocument } from '../../models/MedicalDocument';
import { useThemeColors } from '../../theme';
import { OPEN_WITH_TITLE } from '../../services/pdfCopyOpener';
import { useDocumentViewer } from '../../viewmodels/documents/useDocumentViewer';
import PdfFrame from './PdfFrame';

// The document's file on the detail page (FR07): a View button, then the image or the PDF.
// Every tap on View asks the server again; Close frees what was shown.
// On phones a PDF is not shown here: "Open PDF with…" passes a copy to an app the person picks.
export default function DocumentViewer({ document }: { document: MedicalDocument }) {
  const colors = useThemeColors();
  const viewer = useDocumentViewer(document.profileId);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const pdf = isPdf(document);
  const noun = pdf ? 'PDF' : 'image';

  // only ever show what was opened for this document
  const state = viewer.state.status !== 'idle' && viewer.state.documentId !== document.id ? { status: 'idle' as const } : viewer.state;

  if (state.status === 'ready') {
    const { preview } = state;
    return (
      <View style={styles.wrap}>
        {preview.kind === 'pdf' ? (
          <PdfFrame uri={preview.uri} title={`${document.title} (${preview.fileName})`} />
        ) : (
          <View style={[styles.imageBox, { borderColor: colors.border }]}>
            <Image
              accessibilityLabel={`${document.title}, ${preview.fileName}`}
              source={{ uri: preview.uri }}
              cachePolicy="none"
              contentFit="contain"
              style={[styles.image, aspectRatio ? { aspectRatio } : styles.imageLoading]}
              onLoad={(event) => {
                const { width, height } = event.source;
                if (width > 0 && height > 0) setAspectRatio(width / height);
              }}
              onError={() => {
                setAspectRatio(null);
                viewer.imageFailed();
              }}
            />
          </View>
        )}
        <View>
          <Button
            title={`Close ${noun}`}
            variant="secondary"
            onPress={() => {
              setAspectRatio(null);
              viewer.close();
            }}
          />
        </View>
      </View>
    );
  }

  if (pdf && viewer.opensPdfInOtherApp) return <OpenPdfWithApp document={document} viewer={viewer} state={state} />;

  const loading = state.status === 'loading';
  return (
    <View style={styles.wrap}>
      <View style={[styles.box, { borderColor: state.status === 'error' ? colors.danger : colors.border, backgroundColor: colors.notice }]}>
        {loading ? <ActivityIndicator color={colors.primary} /> : <Icon name={pdf ? 'pdf' : 'image'} size={44} color={colors.textMuted} />}
        <Text accessibilityRole={state.status === 'error' ? 'alert' : undefined} style={[styles.text, { color: state.status === 'error' ? colors.text : colors.textMuted }]}>
          {loading
            ? `Opening the ${noun} securely…`
            : state.status === 'error'
              ? state.message
              : `${pdf ? 'PDF document' : 'Photo'} stored securely.`}
        </Text>
      </View>
      <View>
        <Button
          title={state.status === 'error' ? 'Try again' : `View ${noun}`}
          variant={state.status === 'error' ? 'secondary' : 'primary'}
          loading={loading}
          onPress={() => viewer.open(document)}
        />
      </View>
    </View>
  );
}

export const OPEN_WITH_NOTICE =
  'MediFamily has no PDF viewer on phones. "Open PDF with…" passes a copy of this PDF to an app you choose, such as a PDF reader. That app may keep its own copy, which MediFamily cannot erase.';
export const OFFERED_NOTICE =
  'If you opened the PDF in another app, that app now has its own copy, which MediFamily cannot erase. MediFamily deletes its temporary copy on this phone after 10 minutes (when you next open a PDF or restart the app) or when you sign out.';

type Viewer = ReturnType<typeof useDocumentViewer>;

// Phones: one explicit tap, after the notice, before anything is downloaded or handed over.
function OpenPdfWithApp({ document, viewer, state }: { document: MedicalDocument; viewer: Viewer; state: Viewer['state'] }) {
  const colors = useThemeColors();
  const busy = state.status === 'loading' || state.status === 'handing-off';
  const failed = state.status === 'error';
  const message =
    state.status === 'loading'
      ? 'Preparing the PDF securely…'
      : state.status === 'handing-off'
        ? 'Choose an app to open the PDF.'
        : state.status === 'offered'
          ? OFFERED_NOTICE
          : state.status === 'error'
            ? state.message
            : `PDF document stored securely. ${OPEN_WITH_NOTICE}`;

  return (
    <View style={styles.wrap}>
      <View style={[styles.box, { borderColor: failed ? colors.danger : colors.border, backgroundColor: colors.notice }]}>
        {busy ? <ActivityIndicator color={colors.primary} /> : <Icon name="pdf" size={44} color={colors.textMuted} />}
        <Text accessibilityRole={failed ? 'alert' : undefined} style={[styles.text, { color: failed ? colors.text : colors.textMuted }]}>
          {message}
        </Text>
      </View>
      <View>
        <Button
          title={failed ? 'Try again' : OPEN_WITH_TITLE}
          variant={failed ? 'secondary' : 'primary'}
          loading={busy}
          onPress={() => viewer.open(document)}
        />
      </View>
      {state.status === 'offered' || failed ? (
        <View>
          <Button title="Done" variant="secondary" onPress={viewer.close} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  box: { minHeight: 210, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16, borderWidth: 1.5, borderRadius: 12 },
  text: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  imageBox: { borderWidth: 1.5, borderRadius: 12, overflow: 'hidden' },
  image: { width: '100%' },
  imageLoading: { height: 210 },
});
