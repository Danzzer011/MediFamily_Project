import { daysUntil, splitTimestamp } from './dateTime';
import { BODY_AREAS, type BodyArea, type Symptom } from './Symptom';

export const DATE_RANGES = [
  { value: '7', label: '7 days', days: 7 },
  { value: '30', label: '30 days', days: 30 },
  { value: '90', label: '90 days', days: 90 },
  { value: 'all', label: 'All', days: null },
] as const;
export type DateRange = (typeof DATE_RANGES)[number]['value'];

export const SEVERITY_BANDS = [
  { value: 'all', label: 'Any', min: 1, max: 10 },
  { value: 'low', label: '1–3', min: 1, max: 3 },
  { value: 'mid', label: '4–6', min: 4, max: 6 },
  { value: 'high', label: '7–10', min: 7, max: 10 },
] as const;
export type SeverityBand = (typeof SEVERITY_BANDS)[number]['value'];

export type SymptomFilter = {
  search?: string;
  range?: DateRange;
  severity?: SeverityBand;
  oldestFirst?: boolean;
};

// Search by name, filter by date range and severity, then sort by date. Does not change the given list.
// "7 days" means today and the six days before it, counted in the profile's time zone.
export function filterSymptoms(symptoms: Symptom[], filter: SymptomFilter, timeZone: string, now: Date = new Date()): Symptom[] {
  const search = (filter.search ?? '').trim().toLowerCase();
  const days = DATE_RANGES.find((r) => r.value === (filter.range ?? 'all'))?.days ?? null;
  const band = SEVERITY_BANDS.find((b) => b.value === (filter.severity ?? 'all')) ?? SEVERITY_BANDS[0];

  return symptoms
    .filter((s) => !search || s.name.toLowerCase().includes(search))
    .filter((s) => s.severity >= band.min && s.severity <= band.max)
    .filter((s) => days === null || daysUntil(s.startedAt, timeZone, now) > -days)
    .sort((a, b) => (filter.oldestFirst ? a.startedAt.localeCompare(b.startedAt) : b.startedAt.localeCompare(a.startedAt)));
}

const oneDecimal = (n: number) => Math.round(n * 10) / 10;
const average = (numbers: number[]) => oneDecimal(numbers.reduce((sum, n) => sum + n, 0) / numbers.length);

// null when there is nothing to average, so the screen never shows a made-up 0.
export function averageSeverity(symptoms: Symptom[]): number | null {
  return symptoms.length === 0 ? null : average(symptoms.map((s) => s.severity));
}

export type SymptomFrequency = { name: string; count: number; averageSeverity: number };

// How often each symptom was recorded, most frequent first. "Headache" and " headache " are one symptom.
export function symptomFrequencies(symptoms: Symptom[]): SymptomFrequency[] {
  const groups = new Map<string, { name: string; severities: number[] }>();
  for (const s of symptoms) {
    const name = s.name.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { name, severities: [] };
    group.severities.push(s.severity);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((g) => ({ name: g.name, count: g.severities.length, averageSeverity: average(g.severities) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The average severity of each day that has entries, oldest first, for the chart.
// Only the most recent `limit` days are returned so the labels stay readable on a phone.
export function dailySeverity(symptoms: Symptom[], timeZone: string, limit = 7): { date: string; value: number }[] {
  const days = new Map<string, number[]>();
  for (const s of symptoms) {
    const { date } = splitTimestamp(s.startedAt, timeZone);
    days.set(date, [...(days.get(date) ?? []), s.severity]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-limit)
    .map(([date, values]) => ({ date, value: average(values) }));
}

// How many entries each body area has. Areas with none are 0, so the body map can draw them all.
export function areaCounts(symptoms: Symptom[]): Record<BodyArea, number> {
  const counts = Object.fromEntries(BODY_AREAS.map((area) => [area, 0])) as Record<BodyArea, number>;
  for (const s of symptoms) if (s.bodyArea) counts[s.bodyArea] += 1;
  return counts;
}
