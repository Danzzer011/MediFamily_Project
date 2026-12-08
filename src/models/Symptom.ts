import type { IsoTimestamp, RecordMeta } from './common';

export const MIN_SEVERITY = 1;
export const MAX_SEVERITY = 10;
export const MAX_SYMPTOM_NAME_LENGTH = 100;
export const MAX_SYMPTOM_NOTES_LENGTH = 500;
/** 31 days. Longer problems are recorded as separate entries. */
export const MAX_DURATION_MINUTES = 31 * 24 * 60;

/** Where it was felt. Left and right are the person's own left and right. */
export const BODY_AREAS = [
  'head',
  'neck',
  'chest',
  'abdomen',
  'upper-back',
  'lower-back',
  'left-arm',
  'right-arm',
  'left-leg',
  'right-leg',
] as const;
export type BodyArea = (typeof BODY_AREAS)[number];

export const BODY_AREA_LABELS: Record<BodyArea, string> = {
  head: 'Head',
  neck: 'Neck',
  chest: 'Chest',
  abdomen: 'Abdomen',
  'upper-back': 'Upper back',
  'lower-back': 'Lower back',
  'left-arm': 'Left arm',
  'right-arm': 'Right arm',
  'left-leg': 'Left leg',
  'right-leg': 'Right leg',
};

export function isBodyArea(value: unknown): value is BodyArea {
  return BODY_AREAS.includes(value as BodyArea);
}

/** What the user types in the symptom form (FR10). */
export type SymptomInput = {
  name: string;
  /** Whole number from 1 to 10, as the user rates it. */
  severity: number;
  startedAt: IsoTimestamp;
  durationMinutes: number;
  notes: string | null;
  /** null for symptoms with no single place, such as fatigue. */
  bodyArea: BodyArea | null;
};

export type Symptom = RecordMeta & SymptomInput & { profileId: string };

// 45 -> "45 min", 90 -> "1 h 30 min", 120 -> "2 h"
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
