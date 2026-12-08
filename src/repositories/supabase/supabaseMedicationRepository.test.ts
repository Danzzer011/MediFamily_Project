/**
 * Supabase medication adapter, with the Supabase client replaced by a recording fake.
 * Checks the row mapping, the exact table/RPC mockCalls, validation before any request, and that
 * server errors become the AppErrors the ViewModels expect (through Daniel's unwrap()).
 * The database rules themselves are checked by the migration tests (supabase/tests).
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

import { AppError } from '../../models/errors';
import type { MedicationInput } from '../../models/Medication';
import { toMedication, type MedicationRow } from './supabaseMedicationRepository';

type Call = { kind: string; args: unknown[] };
const mockCalls: Call[] = [];
let mockResult: { data: unknown; error: unknown } = { data: null, error: null };

// A chainable stand-in for supabase.from(...)...: records every call, resolves to mockResult.
function builder(): unknown {
  const target = {} as Record<string, unknown>;
  const proxy: unknown = new Proxy(target, {
    get(_t, prop: string) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(mockResult);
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
    return builder();
  },
  rpc: async (name: string, args: unknown) => {
    mockCalls.push({ kind: 'rpc', args: [name, args] });
    return mockResult;
  },
};
const mockRequireUserId = jest.fn(async () => 'user-1');

jest.mock('../../config/supabase', () => ({
  getSupabase: () => mockClient,
  requireUserId: () => mockRequireUserId(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { supabaseMedicationRepository: repo } = require('./supabaseMedicationRepository') as typeof import('./supabaseMedicationRepository');

const row: MedicationRow = {
  id: 'med-1',
  version: 3,
  created_at: '2026-12-03T10:00:00Z',
  updated_at: '2026-12-03T11:00:00Z',
  profile_id: 'prof-1',
  name: 'Synthetic Med',
  dosage_instructions: '1 tablet',
  reminder_times: ['20:00:00', '08:00:00'],
  treatment_start: '2026-11-01',
  treatment_end: null,
  remaining_quantity: '12.50',
  stock_unit: 'tablets',
  refill_threshold: 14,
};

const input: MedicationInput = {
  name: 'Synthetic Med',
  dosageInstructions: '1 tablet',
  reminderTimes: ['08:00', '20:00'],
  treatmentStart: '2026-11-01',
  treatmentEnd: null,
};

beforeEach(() => {
  mockCalls.length = 0;
  mockResult = { data: null, error: null };
  mockRequireUserId.mockClear();
});

describe('row mapping', () => {
  test('times become HH:mm (sorted), numeric strings become numbers', () => {
    const medication = toMedication(row);
    expect(medication).toMatchObject({
      id: 'med-1',
      profileId: 'prof-1',
      version: 3,
      reminderTimes: ['08:00', '20:00'],
      treatmentEnd: null,
      remainingQuantity: 12.5,
      stockUnit: 'tablets',
      refillThreshold: 14,
    });
  });

  test('unknown stock stays null, never 0', () => {
    const medication = toMedication({ ...row, remaining_quantity: null, stock_unit: null, refill_threshold: null });
    expect([medication.remainingQuantity, medication.stockUnit, medication.refillThreshold]).toEqual([null, null, null]);
  });
});

describe('reads', () => {
  test('listMedications reads the profile’s rows and sorts them by name', async () => {
    mockResult = { data: [{ ...row, id: 'b', name: 'Zinc' }, { ...row, id: 'a', name: 'Aspirin' }], error: null };
    const list = await repo.listMedications('prof-1');
    expect(list.map((m) => m.name)).toEqual(['Aspirin', 'Zinc']);
    expect(mockCalls[0]).toEqual({ kind: 'from', args: ['medications'] });
    expect(mockCalls).toContainEqual({ kind: 'eq', args: ['profile_id', 'prof-1'] });
  });

  test('getMedication: a row hidden by RLS or deleted is not_found', async () => {
    mockResult = { data: null, error: null };
    await expect(repo.getMedication('med-x')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('writes', () => {
  test('createMedication inserts only schedule fields (version, timestamps and stock are set by the database)', async () => {
    mockResult = { data: row, error: null };
    await repo.createMedication('prof-1', { ...input, name: '  Synthetic Med  ' });
    const insert = mockCalls.find((c) => c.kind === 'insert');
    expect(insert?.args[0]).toEqual({
      profile_id: 'prof-1',
      name: 'Synthetic Med',
      dosage_instructions: '1 tablet',
      reminder_times: ['08:00', '20:00'],
      treatment_start: '2026-11-01',
      treatment_end: null,
    });
    expect(mockRequireUserId).toHaveBeenCalled();
  });

  test('invalid input is rejected before any request is sent', async () => {
    await expect(repo.createMedication('prof-1', { ...input, reminderTimes: ['08:00', '08:00'] })).rejects.toMatchObject({
      code: 'validation',
    });
    await expect(
      repo.updateStock('prof-1', 'med-1', 3, { remainingQuantity: -1, stockUnit: 'tablets', refillThreshold: 2 }),
    ).rejects.toMatchObject({ code: 'validation' });
    expect(mockCalls).toEqual([]);
  });

  test('updateMedication calls the version-checked function with the profile id', async () => {
    mockResult = { data: { ...row, version: 4 }, error: null };
    const saved = await repo.updateMedication('prof-1', 'med-1', 3, input);
    expect(mockCalls).toEqual([
      {
        kind: 'rpc',
        args: [
          'update_medication',
          {
            p_profile_id: 'prof-1',
            p_medication_id: 'med-1',
            p_expected_version: 3,
            p_name: 'Synthetic Med',
            p_dosage_instructions: '1 tablet',
            p_reminder_times: ['08:00', '20:00'],
            p_treatment_start: '2026-11-01',
            p_treatment_end: null,
          },
        ],
      },
    ]);
    expect(saved.version).toBe(4);
  });

  test('updateStock(null) clears all three stock fields (not recorded)', async () => {
    mockResult = { data: { ...row, remaining_quantity: null, stock_unit: null, refill_threshold: null }, error: null };
    await repo.updateStock('prof-1', 'med-1', 3, null);
    expect(mockCalls[0].args).toEqual([
      'update_medication_stock',
      {
        p_profile_id: 'prof-1',
        p_medication_id: 'med-1',
        p_expected_version: 3,
        p_remaining_quantity: null,
        p_stock_unit: null,
        p_refill_threshold: null,
      },
    ]);
  });

  test('deleteMedication calls delete_medication with the loaded version', async () => {
    await repo.deleteMedication('prof-1', 'med-1', 3);
    expect(mockCalls[0].args).toEqual(['delete_medication', { p_profile_id: 'prof-1', p_medication_id: 'med-1', p_expected_version: 3 }]);
  });
});

describe('server errors become the app’s errors', () => {
  test.each([
    [{ message: 'stale_record' }, 'stale_record'],
    [{ message: 'not_found' }, 'not_found'],
    [{ message: 'not_allowed' }, 'not_allowed'],
    [{ message: 'validation:Use whole numbers for capsules.' }, 'validation'],
    [{ code: '42501', message: 'permission denied for table medications' }, 'not_allowed'],
    [{ message: 'TypeError: Network request failed' }, 'offline'],
    [{ code: 'PGRST301', message: 'JWT expired' }, 'auth'],
  ])('%p -> %s', async (error, code) => {
    mockResult = { data: null, error };
    const promise = repo.updateStock('prof-1', 'med-1', 3, { remainingQuantity: 5, stockUnit: 'capsules', refillThreshold: 2 });
    await expect(promise).rejects.toBeInstanceOf(AppError);
    await expect(promise).rejects.toMatchObject({ code });
  });

  test('a validation message from the server is shown as written', async () => {
    mockResult = { data: null, error: { message: 'validation:Use whole numbers for capsules.' } };
    await expect(repo.updateStock('prof-1', 'med-1', 3, { remainingQuantity: 5, stockUnit: 'capsules', refillThreshold: 2 })).rejects.toThrow(
      'Use whole numbers for capsules.',
    );
  });

  test('no session -> auth error, nothing sent', async () => {
    mockRequireUserId.mockImplementationOnce(async () => {
      throw new AppError('auth', 'Your session has ended. Please log in again.');
    });
    await expect(repo.deleteMedication('prof-1', 'med-1', 3)).rejects.toMatchObject({ code: 'auth' });
    expect(mockCalls).toEqual([]);
  });
});

describe('data source switch', () => {
  function loadRepositories(source: string | undefined) {
    const previous = process.env.EXPO_PUBLIC_DATA_SOURCE;
    if (source === undefined) delete process.env.EXPO_PUBLIC_DATA_SOURCE;
    else process.env.EXPO_PUBLIC_DATA_SOURCE = source;
    let loaded!: { medication: unknown; prescription: { listPrescriptions(id: string): Promise<unknown> } };
    jest.isolateModules(() => {
      /* eslint-disable @typescript-eslint/no-require-imports */
      loaded = {
        medication: require('../medicationRepository').medicationRepository,
        prescription: require('../prescriptionRepository').prescriptionRepository,
      };
      /* eslint-enable @typescript-eslint/no-require-imports */
    });
    if (previous === undefined) delete process.env.EXPO_PUBLIC_DATA_SOURCE;
    else process.env.EXPO_PUBLIC_DATA_SOURCE = previous;
    return loaded;
  }

  test('supabase mode uses the Supabase medication adapter, and prescriptions say they are not connected', async () => {
    const { medication, prescription } = loadRepositories('supabase');
    expect(Object.keys(medication as object).sort()).toEqual(Object.keys(repo).sort());
    // it really talks to Supabase (the mocked client), not to the demo data
    mockResult = { data: [], error: null };
    await (medication as { listMedications(id: string): Promise<unknown> }).listMedications('prof-1');
    expect(mockCalls).toContainEqual({ kind: 'from', args: ['medications'] });
    await expect(prescription.listPrescriptions('prof-1')).rejects.toThrow('Prescriptions are not connected to the cloud yet');
  });

  test('demo mode keeps the demo adapters (no Supabase calls)', async () => {
    const { prescription } = loadRepositories(undefined);
    await expect(prescription.listPrescriptions('demo-profile-father')).rejects.toMatchObject({ code: 'auth' }); // demo login required
    expect(mockCalls).toEqual([]);
  });
});
