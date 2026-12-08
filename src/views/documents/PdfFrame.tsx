// Android and iOS: no in-app PDF viewer in this version. The viewer refuses PDFs on phones before
// downloading them (see documentPreviewService), so this is never shown there.
export default function PdfFrame(_props: { uri: string; title: string }) {
  return null;
}
