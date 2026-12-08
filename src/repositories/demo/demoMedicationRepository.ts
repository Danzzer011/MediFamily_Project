// DEMONSTRATION DATA — see demoDatabase.ts.
import { AppError } from '../../models/errors';
import type { Medication, MedicationInput, MedicationStock } from '../../models/Medication';
import { medicationInputProblem } from '../../models/medicationValidation';
import { stockProblem } from '../../models/stock';
import type { MedicationRepository } from '../medicationRepository';
import {
  demoRequest,
  demoTables,
  findAccessibleProfile,
  newDemoId,
  nowIso,
  removeWhere,
  requireDemoAccount,
} from './demoDatabase';

// The backend checks the same rules as the form (database constraints in Phase 2),
// so a request that skips the form still cannot store an invalid schedule.
function checkInput(input: MedicationInput): void {
  const problem = medicationInputProblem(input);
  if (problem) throw new AppError('validation', problem);
}

// FR06: tracked stock has all three fields, with finite amounts of zero or more.
function checkStock(stock: MedicationStock): void {
  const problem = stockProblem(stock);
  if (problem) throw new AppError('validation', problem);
}

function copyMedication(medication: Medication): Medication {
  return { ...medication, reminderTimes: [...medication.reminderTimes] };
}

function scheduleFields(input: MedicationInput) {
  return {
    name: input.name.trim(),
    dosageInstructions: input.dosageInstructions.trim(),
    reminderTimes: [...input.reminderTimes].sort(),
    treatmentStart: input.treatmentStart,
    treatmentEnd: input.treatmentEnd,
  };
}

/**
 * Finds a medication for a versioned change, in the same order as the server functions:
 * the profile is checked first (no access -> error, nothing revealed), then the medication of
 * THAT profile. Missing or changed since it was opened -> stale (reload needed).
 */
function findCurrentMedication(profileId: string, medicationId: string, expectedVersion: number): Medication {
  const account = requireDemoAccount();
  findAccessibleProfile(profileId, account.id);
  const medication = demoTables.medications.find((m) => m.id === medicationId && m.profileId === profileId);
  if (!medication || medication.version !== expectedVersion) throw new AppError('stale_record');
  return medication;
}

export const demoMedicationRepository: MedicationRepository = {
  async listMedications(profileId) {
    await demoRequest('read');
    const account = requireDemoAccount();
    findAccessibleProfile(profileId, account.id);
    return demoTables.medications
      .filter((m) => m.profileId === profileId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(copyMedication);
  },

  async getMedication(medicationId) {
    await demoRequest('read');
    const account = requireDemoAccount();
    const medication = demoTables.medications.find((m) => m.id === medicationId);
    if (!medication) throw new AppError('not_found');
    findAccessibleProfile(medication.profileId, account.id);
    return copyMedication(medication);
  },

  async createMedication(profileId, input) {
    await demoRequest('write');
    const account = requireDemoAccount();
    findAccessibleProfile(profileId, account.id);
    checkInput(input);
    const time = nowIso();
    const medication: Medication = {
      id: newDemoId('medication'),
      version: 1,
      createdAt: time,
      updatedAt: time,
      profileId,
      ...scheduleFields(input),
      remainingQuantity: null,
      stockUnit: null,
      refillThreshold: null,
    };
    demoTables.medications.push(medication);
    return copyMedication(medication);
  },

  async updateMedication(profileId, medicationId, expectedVersion, input) {
    await demoRequest('write');
    checkInput(input);
    const medication = findCurrentMedication(profileId, medicationId, expectedVersion);
    Object.assign(medication, scheduleFields(input), { version: medication.version + 1, updatedAt: nowIso() });
    return copyMedication(medication);
  },

  async deleteMedication(profileId, medicationId, expectedVersion) {
    await demoRequest('write');
    findCurrentMedication(profileId, medicationId, expectedVersion);
    removeWhere(demoTables.medications, (m) => m.id === medicationId);
    // prescriptions keep the written medicine; only the link is cleared, which changes their
    // version so an open prescription form cannot restore the removed link (data plan §7)
    for (const prescription of demoTables.prescriptions) {
      const linked = prescription.medicines.filter((item) => item.medicationId === medicationId);
      if (linked.length === 0) continue;
      linked.forEach((item) => (item.medicationId = null));
      prescription.version += 1;
      prescription.updatedAt = nowIso();
    }
  },

  async updateStock(profileId, medicationId, expectedVersion, stock) {
    await demoRequest('write');
    if (stock) checkStock(stock);
    const medication = findCurrentMedication(profileId, medicationId, expectedVersion);
    Object.assign(medication, {
      remainingQuantity: stock?.remainingQuantity ?? null,
      stockUnit: stock ? stock.stockUnit.trim() : null,
      refillThreshold: stock?.refillThreshold ?? null,
      version: medication.version + 1,
      updatedAt: nowIso(),
    });
    return copyMedication(medication);
  },
};
