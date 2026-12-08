// ?documentId= opens one document. Once the user has left it for the list, the address must drop it,
// otherwise reloading the page would open that document again.
export function shouldDropDocumentLink(from: string, to: string, documentId: string | undefined): boolean {
  return Boolean(documentId) && from !== 'list' && to === 'list';
}
