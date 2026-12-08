import { describe, expect, it } from '@jest/globals';

import type { Symptom } from './Symptom';
import { buildReportHtml, escapeHtml } from './symptomReport';

const symptom: Symptom = {
  id: '1',
  profileId: 'p',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  version: 1,
  name: '<script>alert(1)</script>',
  severity: 6,
  startedAt: '2026-11-01T10:00:00.000Z',
  durationMinutes: 90,
  notes: 'Tom & "Sam"',
  bodyArea: 'head',
};

const details = { profileName: 'A <b>', periodLabel: '30 days', timeZone: 'UTC', createdAt: '2026-11-02T08:30:00.000Z' };

describe('doctor report', () => {
  it('escapes everything the user typed', () => {
    const html = buildReportHtml([symptom], details);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Tom &amp; &quot;Sam&quot;');
  });

  it('shows the totals, the area and the creation time', () => {
    const html = buildReportHtml([symptom], details);
    expect(html).toContain('1 entry, average severity 6/10');
    expect(html).toContain('<td>Head</td>');
    expect(html).toContain('Created 2026-11-02 08:30');
  });

  it('does not invent an average when there are no entries', () => {
    expect(buildReportHtml([], details)).toContain('<p>0 entries.</p>');
  });

  it('escapes quotes and ampersands', () => {
    expect(escapeHtml(`'&"`)).toBe('&#39;&amp;&quot;');
  });
});
