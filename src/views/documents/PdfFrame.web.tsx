import { createElement } from 'react';

// Web: the browser's own PDF viewer draws the temporary blob: URL inside the page.
// Nothing is sent to an online viewer.
export default function PdfFrame({ uri, title }: { uri: string; title: string }) {
  return createElement('iframe', {
    src: uri,
    title,
    style: { width: '100%', height: 640, border: 0, borderRadius: 12, backgroundColor: '#ffffff' },
  });
}
