import type { Measurement, MeasurementInput } from '../models/Measurement';
import { demoMeasurementRepository } from './demo/demoMeasurementRepository';

/** Health measurements of one profile (FR08). The caller must have access to the profile. */
export type MeasurementRepository = {
  /** Newest first. */
  list(profileId: string): Promise<Measurement[]>;
  create(profileId: string, input: MeasurementInput): Promise<Measurement>;
  /**
   * Takes the version that was loaded. Throws `AppError('stale_record')` if the reading
   * was changed or deleted since, and then changes nothing.
   */
  update(profileId: string, id: string, expectedVersion: number, input: MeasurementInput): Promise<Measurement>;
  /** Takes the version that was loaded; throws `AppError('stale_record')` if it is outdated. */
  remove(profileId: string, id: string, expectedVersion: number): Promise<void>;
};

// Phase 1: demonstration data. Replace with the Supabase adapter in Phase 2.
export const measurementRepository: MeasurementRepository = demoMeasurementRepository;
