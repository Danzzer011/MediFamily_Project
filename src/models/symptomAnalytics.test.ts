import { describe, expect, it } from '@jest/globals';

import type { Symptom } from './Symptom';
import { areaCounts, averageSeverity, dailySeverity, filterSymptoms, symptomFrequencies } from './symptomAnalytics';

const NOW = new Date('2026-12-07T12:00:00.000Z');

function symptom(id: string, name: string, severity: number, startedAt: string): Symptom {
  return { id, profileId: 'p1', version: 1, createdAt: startedAt, updatedAt: startedAt, name, severity, startedAt, durationMinutes: 30, notes: null, bodyArea: null };
}

const list = [
  symptom('a', 'Headache', 4, '2026-12-01T08:00:00.000Z'),
  symptom('b', 'headache ', 7, '2026-12-06T08:00:00.000Z'),
  symptom('c', 'Cough', 2, '2026-12-06T20:00:00.000Z'),
  symptom('d', 'Nausea', 9, '2026-10-01T08:00:00.000Z'),
];
const ids = (symptoms: Symptom[]) => symptoms.map((s) => s.id);

describe('filterSymptoms (FR10)', () => {
  it('sorts newest first by default and can reverse the order', () => {
    expect(ids(filterSymptoms(list, {}, 'UTC', NOW))).toEqual(['c', 'b', 'a', 'd']);
    expect(ids(filterSymptoms(list, { oldestFirst: true }, 'UTC', NOW))).toEqual(['d', 'a', 'b', 'c']);
  });

  it('combines search, date range and severity', () => {
    expect(ids(filterSymptoms(list, { search: 'HEAD', range: '7', severity: 'high' }, 'UTC', NOW))).toEqual(['b']);
  });

  it('counts 7 days as today and the six days before it', () => {
    expect(ids(filterSymptoms(list, { range: '7' }, 'UTC', NOW))).toEqual(['c', 'b', 'a']);
    expect(ids(filterSymptoms(list, { range: '7' }, 'UTC', new Date('2026-12-08T12:00:00.000Z')))).toEqual(['c', 'b']);
  });
});

describe('symptom analytics (FR10)', () => {
  it('averages severity to one decimal, and gives null for an empty list', () => {
    expect(averageSeverity(list)).toBe(5.5);
    expect(averageSeverity([])).toBeNull();
  });

  it('counts the same name together whatever its capitals and spaces', () => {
    expect(symptomFrequencies(list)[0]).toEqual({ name: 'Headache', count: 2, averageSeverity: 5.5 });
    expect(symptomFrequencies(list)).toHaveLength(3);
  });

  it('counts entries per body area and ignores entries without one', () => {
    const counts = areaCounts([{ ...list[0], bodyArea: 'head' }, { ...list[1], bodyArea: 'head' }, list[2]]);
    expect(counts.head).toBe(2);
    expect(counts.chest).toBe(0);
  });

  it('averages each day for the chart, oldest first, keeping the latest days', () => {
    expect(dailySeverity(list, 'UTC', 2)).toEqual([
      { date: '2026-12-01', value: 4 },
      { date: '2026-12-06', value: 4.5 },
    ]);
  });
});
