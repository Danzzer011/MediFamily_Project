import { describe, expect, it } from '@jest/globals';

import { shouldDropDocumentLink } from './documentLink';

const ID = '11111111-1111-4111-8111-111111111111';

describe('shouldDropDocumentLink', () => {
  it('drops the link when the user leaves a document for the list', () => {
    expect(shouldDropDocumentLink('view', 'list', ID)).toBe(true);
    expect(shouldDropDocumentLink('edit', 'list', ID)).toBe(true);
  });

  it('keeps the link while it is still being opened or the document is on screen', () => {
    expect(shouldDropDocumentLink('list', 'list', ID)).toBe(false);
    expect(shouldDropDocumentLink('list', 'view', ID)).toBe(false);
    expect(shouldDropDocumentLink('view', 'edit', ID)).toBe(false);
    expect(shouldDropDocumentLink('edit', 'view', ID)).toBe(false);
  });

  it('does nothing when the page was opened without a link', () => {
    expect(shouldDropDocumentLink('view', 'list', undefined)).toBe(false);
  });
});
