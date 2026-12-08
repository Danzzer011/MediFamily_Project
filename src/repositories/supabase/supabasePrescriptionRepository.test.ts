/**
 * Supabase prescription adapter, with the Supabase client replaced by a recording fake.
 * Checks the row mapping, the exact RPC calls (profile id, version, medicine JSON), validation
 * before any request, missing attachments, and server errors mapped by Daniel's unwrap().
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

import type { PrescriptionInput } from '../../models/Prescription';
import { toPrescription, type PrescriptionRow } from './supabasePrescriptionRepository';

type Call = { kind: string; args: unknown[] };
const mockCalls: Call[] = [];
// results handed out in order, one per awaited request
const mockResults: { data: unknown; error: unknown }[] = [];
const next = () => mockResults.shift() ?? { data: null, error: null };

function mockBuilder(): unknown {
  const proxy: unknown = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(next());
      return (...args: unknown[]) => {
        mockCalls.push({ kind: prop, args });
        return proxy;
      };
    },
  });
  return proxy;
}

const mockClient = {
  from: (table: string) => {
    mockCalls.push({ kind: 'from', args: [table] });
    return mockBuilder();
  },
  rpc: async (name: string, args: unknown) => {
    mockCalls.push({ kind: 'rpc', args: [name, args] });
    return next();
  },
};

jest.mock('../../config/supabase', () => ({
  getSupabase: () => mockClient,
  requireUserId: async () => 'user-1',
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { supabasePrescriptionRepository: repo } = require('./supabasePrescriptionRepository') as typeof import('./supabasePrescriptionRepository');

const row: PrescriptionRow = {
  id: 'rx-1',
  version: 4,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T11:00:00Z',
  profile_id: 'prof-1',
  doctor_name: 'Dr. Synthetic',
  speciality: 'GP',
  visit_date: '2026-11-20',
  attachment_document_id: 'doc-1',
  prescription_medicines: [
    { id: 'm2', medicine_name: 'Cream', dosage_instructions: null, medication_id: null, position: 1 },
    { id: 'm1', medicine_name: 'Synthetic Med', dosage_instructions: 'Twice daily', medication_id: 'med-1', position: 0 },
  ],
};

const input: PrescriptionInput = {
  doctorName: ' Dr. Synthetic ',
  speciality: 'GP',
  visitDate: '2026-11-20',
  attachmentDocumentId: 'doc-1',
  medicines: [
    { id: 'm1', medicineName: 'Synthetic Med', dosageInstructions: 'Twice daily', medicationId: 'med-1' },
    { medicineName: 'Cream', dosageInstructions: '  ', medicationId: null },
  ],
};

beforeEach(() => {
  mockCalls.length = 0;
  mockResults.length = 0;
});

describe('row mapping', () => {
  test('medicines come back in their written order', () => {
    const prescription = toPrescription(row);
    expect(prescription.medicines.map((m) => m.medicineName)).toEqual(['Synthetic Med', 'Cream']);
    expect(prescription).toMatchObject({ profileId: 'prof-1', version: 4, attachmentDocumentId: 'doc-1' });
  });
});

describe('reads', () => {
  test('getPrescription: an attachment hidden by the document read policy is reported as missing', async () => {
    mockResults.push({ data: row, error: null }, { data: null, error: null });
    const prescription = await repo.getPrescription('rx-1');
    expect(prescription.attachment).toBeNull();
    expect(prescription.attachmentMissing).toBe(true);
    // metadata only, same profile, never a file download
    expect(mockCalls).toContainEqual({ kind: 'from', args: ['medical_documents'] });
    expect(mockCalls).toContainEqual({ kind: 'eq', args: ['profile_id', 'prof-1'] });
  });

  test('getPrescription: not visible (deleted or no access) -> not_found', async () => {
    mockResults.push({ data: null, error: null });
    await expect(repo.getPrescription('rx-x')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('writes', () => {
  test('updatePrescription calls save_prescription with the profile id, version and medicine list', async () => {
    mockResults.push({ data: { ...row, version: 5 }, error: null }, { data: { ...row, version: 5 }, error: null });
    const saved = await repo.updatePrescription('prof-1', 'rx-1', 4, input);
    expect(mockCalls[0]).toEqual({
      kind: 'rpc',
      args: [
        'save_prescription',
        {
          p_profile_id: 'prof-1',
          p_prescription_id: 'rx-1',
          p_expected_version: 4,
          p_doctor_name: 'Dr. Synthetic',
          p_speciality: 'GP',
          p_visit_date: '2026-11-20',
          p_attachment_document_id: 'doc-1',
          p_medicines: [
            { id: 'm1', medicine_name: 'Synthetic Med', dosage_instructions: 'Twice daily', medication_id: 'med-1' },
            { id: null, medicine_name: 'Cream', dosage_instructions: null, medication_id: null },
          ],
        },
      ],
    });
    expect(saved.version).toBe(5);
  });

  test('createPrescription sends no id and no version', async () => {
    mockResults.push({ data: { ...row, version: 1 }, error: null }, { data: { ...row, version: 1 }, error: null });
    await repo.createPrescription('prof-1', input);
    const args = mockCalls[0].args[1] as Record<string, unknown>;
    expect([args.p_prescription_id, args.p_expected_version]).toEqual([null, null]);
  });

  test('invalid input is rejected before any request', async () => {
    await expect(repo.createPrescription('prof-1', { ...input, medicines: [] })).rejects.toMatchObject({ code: 'validation' });
    expect(mockCalls).toEqual([]);
  });

  test('delete and link pass the profile id and the loaded version', async () => {
    await repo.deletePrescription('prof-1', 'rx-1', 4);
    mockResults.push({ data: row, error: null }, { data: row, error: null });
    await repo.linkMedication('prof-1', 'rx-1', 4, 'm2', 'med-2');
    expect(mockCalls[0].args).toEqual(['delete_prescription', { p_profile_id: 'prof-1', p_prescription_id: 'rx-1', p_expected_version: 4 }]);
    expect(mockCalls[1].args).toEqual([
      'link_prescription_medicine',
      { p_profile_id: 'prof-1', p_prescription_id: 'rx-1', p_expected_version: 4, p_medicine_id: 'm2', p_medication_id: 'med-2' },
    ]);
  });

  test.each([
    [{ message: 'stale_record' }, 'stale_record'],
    [{ message: 'not_found' }, 'not_found'],
    [{ message: 'validation:This document is being deleted and cannot be attached. Choose another file.' }, 'validation'],
    [{ code: '23503', message: 'insert or update violates foreign key constraint' }, 'not_found'],
  ])('server error %p -> %s', async (error, code) => {
    mockResults.push({ data: null, error });
    await expect(repo.updatePrescription('prof-1', 'rx-1', 4, input)).rejects.toMatchObject({ code });
  });
});
