import { AppError } from '../../models/errors';
import type { PrescriptionRepository } from '../prescriptionRepository';

// Prescriptions (FR04) are not connected to Supabase yet: their migration waits for the
// shared medical_documents table (documents module). In Supabase mode this adapter is used
// instead of the demo data, so a real login is never mixed with demonstration records and no
// prescription is ever "saved" where it would be lost. Every screen shows this message.
export const PRESCRIPTIONS_NOT_CONNECTED =
  'Prescriptions are not connected to the cloud yet. They will be available after the medical documents storage is ready.';

function notConnected(): never {
  throw new AppError('unknown', PRESCRIPTIONS_NOT_CONNECTED);
}

export const pendingPrescriptionRepository: PrescriptionRepository = {
  listPrescriptions: async () => notConnected(),
  getPrescription: async () => notConnected(),
  createPrescription: async () => notConnected(),
  updatePrescription: async () => notConnected(),
  deletePrescription: async () => notConnected(),
  linkMedication: async () => notConnected(),
};
