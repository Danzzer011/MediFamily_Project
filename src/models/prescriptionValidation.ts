import type { PrescriptionInput } from './Prescription';
import {
  MAX_PRESCRIBED_MEDICINES,
  validateDoctorName,
  validatePrescribedMedicine,
  validateSpeciality,
  validateVisitDate,
} from './validation';

/**
 * FR04 prescription rules, shared by the form ViewModel and the repository.
 * Written instructions are stored exactly as typed and are never turned into a schedule.
 */

export type PrescriptionFormValues = {
  doctorName: string;
  speciality: string;
  visitDate: string;
  medicines: { name: string; instructions: string }[];
};

export type PrescriptionFormErrors = {
  doctorName: string;
  speciality: string;
  visitDate: string;
  /** One entry per medicine row, same order as the form. */
  medicines: { name: string; instructions: string }[];
  /** A message about the list as a whole, e.g. no medicines. */
  medicineList: string;
};

export function validatePrescriptionForm(values: PrescriptionFormValues): { ok: boolean; errors: PrescriptionFormErrors } {
  const medicines = values.medicines.map((m) => {
    const result = validatePrescribedMedicine(m.name, m.instructions);
    return { name: result.name ?? '', instructions: result.instructions ?? '' };
  });
  let medicineList = '';
  if (values.medicines.length === 0) medicineList = 'Add at least one medicine.';
  else if (values.medicines.length > MAX_PRESCRIBED_MEDICINES) medicineList = `Add at most ${MAX_PRESCRIBED_MEDICINES} medicines.`;

  const errors: PrescriptionFormErrors = {
    doctorName: validateDoctorName(values.doctorName) ?? '',
    speciality: validateSpeciality(values.speciality) ?? '',
    visitDate: validateVisitDate(values.visitDate) ?? '',
    medicines,
    medicineList,
  };
  const ok =
    !errors.doctorName &&
    !errors.speciality &&
    !errors.visitDate &&
    !errors.medicineList &&
    medicines.every((m) => !m.name && !m.instructions);
  return { ok, errors };
}

/** Repository / backend side re-check. Returns the first problem, or null when valid. */
export function prescriptionInputProblem(input: PrescriptionInput): string | null {
  const { ok, errors } = validatePrescriptionForm({
    doctorName: input.doctorName,
    speciality: input.speciality,
    visitDate: input.visitDate,
    medicines: input.medicines.map((m) => ({ name: m.medicineName, instructions: m.dosageInstructions ?? '' })),
  });
  if (ok) return null;
  const medicineProblem = errors.medicines.map((m) => m.name || m.instructions).find(Boolean);
  return (
    errors.doctorName ||
    errors.speciality ||
    errors.visitDate ||
    errors.medicineList ||
    medicineProblem ||
    'Please check the prescription details.'
  );
}
