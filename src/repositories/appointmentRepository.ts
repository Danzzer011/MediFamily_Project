import { DATA_SOURCE } from '../config/dataSource';
import type { Appointment, AppointmentInput } from '../models/Appointment';
import { demoAppointmentRepository } from './demo/demoAppointmentRepository';
import { supabaseAppointmentRepository } from './supabase/supabaseAppointmentRepository';

/** Appointments of one profile (FR05). The caller must have access to the profile. */
export type AppointmentRepository = {
  /** Soonest first. */
  list(profileId: string): Promise<Appointment[]>;
  create(profileId: string, input: AppointmentInput): Promise<Appointment>;
  /**
   * Takes the version that was loaded. Throws `AppError('stale_record')` if the appointment
   * was changed or deleted since, and then changes nothing.
   */
  update(profileId: string, id: string, expectedVersion: number, input: AppointmentInput): Promise<Appointment>;
  /** Takes the version that was loaded; throws `AppError('stale_record')` if it is outdated. */
  remove(profileId: string, id: string, expectedVersion: number): Promise<void>;
};

export const appointmentRepository: AppointmentRepository = DATA_SOURCE === 'supabase' ? supabaseAppointmentRepository : demoAppointmentRepository;
