/**
 * Behaviour (contract) tests for the medication and prescription repositories, run against the
 * Phase 1 in-memory demo adapter. They check the rules the Supabase adapter must keep:
 * deletion rules, stale-write rejection, profile access isolation and same-profile links.
 *
 * Limitation: the demo adapter is NOT persistent and NOT a real backend. These tests do not
 * prove Row Level Security, database transactions or persistence after restart; those need
 * the shared Supabase foundation (see docs/mazen/integration-handoff.md).
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { PrescriptionInput } from '../../models/Prescription';
import { documentRepository } from '../documentRepository';
import { medicationRepository } from '../medicationRepository';
import { prescriptionRepository } from '../prescriptionRepository';
import { demoTables, setDemoCurrentAccount } from './demoDatabase';

// The repository switch also loads the shared Supabase client (unused in demo mode), whose
// session storage needs AsyncStorage: use the library's own Jest mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.setTimeout(30000);

// Seed data (synthetic): "Demo Father" is created by Daniel and shared with Mohab (accepted).
// "Demo Grandmother" is created by Mazen; Daniel only has a PENDING invitation to it.
const FATHER = 'demo-profile-father';
const GRANDMOTHER = 'demo-profile-grandmother';

const newMedication = {
  name: 'Synthetic Med Contract',
  dosageInstructions: '1 tablet',
  reminderTimes: ['09:00'],
  treatmentStart: '2026-10-01',
  treatmentEnd: null,
};

function prescriptionInput(medicationId: string | null, attachmentDocumentId: string | null = null): PrescriptionInput {
  return {
    doctorName: 'Dr. Synthetic',
    speciality: 'General practice',
    visitDate: '2026-10-20',
    medicines: [{ medicineName: 'Synthetic Med Contract', dosageInstructions: 'Once daily', medicationId }],
    attachmentDocumentId,
  };
}

beforeEach(() => setDemoCurrentAccount('demo-account-daniel'));

describe('deletion rules (FR04, data plan §8)', () => {
  test('deleting a prescription removes it but keeps the linked medication schedule and the attached document', async () => {
    const medication = await medicationRepository.createMedication(FATHER, newMedication);
    const [document] = await documentRepository.list(FATHER);
    const prescription = await prescriptionRepository.createPrescription(FATHER, prescriptionInput(medication.id, document.id));

    await prescriptionRepository.deletePrescription(FATHER, prescription.id, prescription.version);

    await expect(prescriptionRepository.getPrescription(prescription.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(medicationRepository.getMedication(medication.id)).resolves.toMatchObject({ id: medication.id });
    expect((await documentRepository.list(FATHER)).some((d) => d.id === document.id)).toBe(true);
  });

  test('deleting a medication clears the link but keeps the written prescription medicine, and bumps the prescription version', async () => {
    const medication = await medicationRepository.createMedication(FATHER, newMedication);
    const prescription = await prescriptionRepository.createPrescription(FATHER, prescriptionInput(medication.id));

    await medicationRepository.deleteMedication(FATHER, medication.id, medication.version);

    const after = await prescriptionRepository.getPrescription(prescription.id);
    expect(after.medicines[0]).toMatchObject({ medicineName: 'Synthetic Med Contract', dosageInstructions: 'Once daily', medicationId: null });
    expect(after.version).toBe(prescription.version + 1);
  });

  test('unlinking an attachment keeps the document in Medical documents', async () => {
    const [document] = await documentRepository.list(FATHER);
    const prescription = await prescriptionRepository.createPrescription(FATHER, prescriptionInput(null, document.id));
    await prescriptionRepository.updatePrescription(FATHER, prescription.id, prescription.version, prescriptionInput(null, null));
    expect((await documentRepository.list(FATHER)).some((d) => d.id === document.id)).toBe(true);
  });
});

describe('stale edits and deletions are rejected (FR09)', () => {
  test('an update with an old version is rejected and does not overwrite the newer data', async () => {
    const medication = await medicationRepository.createMedication(FATHER, newMedication);
    await medicationRepository.updateMedication(FATHER, medication.id, medication.version, { ...newMedication, dosageInstructions: '2 tablets' });

    await expect(
      medicationRepository.updateMedication(FATHER, medication.id, medication.version, { ...newMedication, dosageInstructions: 'stale' }),
    ).rejects.toMatchObject({ code: 'stale_record' });
    expect((await medicationRepository.getMedication(medication.id)).dosageInstructions).toBe('2 tablets');
  });

  test('a stock update with an old version is rejected', async () => {
    const medication = await medicationRepository.createMedication(FATHER, newMedication);
    await medicationRepository.updateStock(FATHER, medication.id, medication.version, { remainingQuantity: 10, stockUnit: 'tablets', refillThreshold: 5 });
    await expect(
      medicationRepository.updateStock(FATHER, medication.id, medication.version, { remainingQuantity: 99, stockUnit: 'tablets', refillThreshold: 5 }),
    ).rejects.toMatchObject({ code: 'stale_record' });
  });

  test('deleting a prescription that someone else changed is rejected', async () => {
    const prescription = await prescriptionRepository.createPrescription(FATHER, prescriptionInput(null));
    await prescriptionRepository.updatePrescription(FATHER, prescription.id, prescription.version, {
      ...prescriptionInput(null),
      speciality: 'Cardiology',
    });
    await expect(prescriptionRepository.deletePrescription(FATHER, prescription.id, prescription.version)).rejects.toMatchObject({
      code: 'stale_record',
    });
  });
});

describe('profile access isolation and same-profile links', () => {
  test('a pending invitation does not give access to the profile’s medications', async () => {
    // Daniel has only a pending invitation to the grandmother's profile
    await expect(medicationRepository.listMedications(GRANDMOTHER)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(prescriptionRepository.listPrescriptions(GRANDMOTHER)).rejects.toMatchObject({ code: 'not_allowed' });
  });

  test('an accepted member can read the shared profile’s medications', async () => {
    setDemoCurrentAccount('demo-account-mohab');
    await expect(medicationRepository.listMedications(FATHER)).resolves.toEqual(expect.any(Array));
  });

  test('a prescription cannot link a medication or a document from another profile', async () => {
    setDemoCurrentAccount('demo-account-mazen');
    const otherProfileMedication = demoTables.medications.find((m) => m.profileId === GRANDMOTHER);
    expect(otherProfileMedication).toBeDefined();
    setDemoCurrentAccount('demo-account-daniel');
    await expect(
      prescriptionRepository.createPrescription(FATHER, prescriptionInput(otherProfileMedication!.id)),
    ).rejects.toMatchObject({ code: 'stale_record' });

    const fatherDocument = demoTables.documents.find((d) => d.profileId === FATHER);
    setDemoCurrentAccount('demo-account-mazen');
    await expect(
      prescriptionRepository.createPrescription(GRANDMOTHER, prescriptionInput(null, fatherDocument!.id)),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  test('a rejected prescription save leaves nothing half-saved', async () => {
    const before = demoTables.prescriptions.length;
    await expect(
      prescriptionRepository.createPrescription(FATHER, { ...prescriptionInput(null), medicines: [] }),
    ).rejects.toMatchObject({ code: 'validation' });
    expect(demoTables.prescriptions.length).toBe(before);
  });

  test('invalid stock values are rejected by the repository, not only by the form', async () => {
    const medication = await medicationRepository.createMedication(FATHER, newMedication);
    await expect(
      medicationRepository.updateStock(FATHER, medication.id, medication.version, { remainingQuantity: -1, stockUnit: 'tablets', refillThreshold: 5 }),
    ).rejects.toMatchObject({ code: 'validation' });
    await expect(
      medicationRepository.updateStock(FATHER, medication.id, medication.version, {
        remainingQuantity: Number.POSITIVE_INFINITY,
        stockUnit: 'tablets',
        refillThreshold: 5,
      }),
    ).rejects.toMatchObject({ code: 'validation' });
  });
});
