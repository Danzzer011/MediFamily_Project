import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { AppointmentInput } from '../../models/Appointment';
import type { MeasurementInput } from '../../models/Measurement';
import { supabaseAppointmentRepository as appointments } from './supabaseAppointmentRepository';
import { supabaseMeasurementRepository as measurements } from './supabaseMeasurementRepository';

type Result = { data: unknown; error: {message: string} | null };
const mockResult = jest.fn<() => Promise<Result>>();
const mockRequireUserId = jest.fn<() => Promise<string>>();
const mockQuery = {
  select: jest.fn().mockReturnThis(),
  eq: jest.fn().mockReturnThis(),
  insert: jest.fn().mockReturnThis(),
  order: mockResult,
  single: mockResult,
  maybeSingle: mockResult,
};
const mockClient = {from: jest.fn(() => mockQuery), rpc: jest.fn<(...args: unknown[]) => Promise<Result>>()};

jest.mock('../../config/supabase', () => ({
  getSupabase: () => mockClient,
  requireUserId: () => mockRequireUserId(),
}));

const metadata = {id: 'record-1', profile_id: 'profile-1', version: 1, created_at: '2026-12-07T17:15:00Z', updated_at: '2026-12-07T17:15:00Z'};
const appointment: AppointmentInput = {
  doctorName: 'Synthetic doctor', startsAt: '2026-12-18T15:45:00.000Z', location: null, notes: 'Synthetic notes', status: 'missed',
};
const appointmentRow = { ...metadata, doctor_name: appointment.doctorName, starts_at: appointment.startsAt, location: null, notes: appointment.notes, status: appointment.status };

beforeEach(() => {
  jest.clearAllMocks();
  mockResult.mockReset();
  mockClient.rpc.mockReset();
  mockRequireUserId.mockReset().mockResolvedValue('account');
});

describe('Supabase appointments', () => {
  it('lists profile-scoped appointments in chronological order and preserves the scheduled instant and status', async () => {
    mockResult.mockResolvedValueOnce({data: [appointmentRow], error: null});
    await expect(appointments.list('profile-1')).resolves.toEqual([expect.objectContaining(appointment)]);
    expect(mockQuery.eq).toHaveBeenCalledWith('profile_id', 'profile-1');
    expect(mockQuery.order).toHaveBeenCalledWith('starts_at');
  });

  it('creates without client-managed metadata and updates through a versioned RPC', async () => {
    mockResult.mockResolvedValueOnce({data: appointmentRow, error: null});
    await appointments.create('profile-1', appointment);
    expect(mockQuery.insert).toHaveBeenCalledWith({
      profile_id: 'profile-1', doctor_name: appointment.doctorName, starts_at: appointment.startsAt,
      location: null, notes: appointment.notes, status: 'missed',
    });
    mockResult.mockResolvedValueOnce({data: {id: 'record-1'}, error: null});
    mockClient.rpc.mockResolvedValueOnce({data: {...appointmentRow, version: 2, status: 'completed'}, error: null});
    await expect(appointments.update('profile-1', 'record-1', 1, {...appointment, status: 'completed'}))
      .resolves.toMatchObject({version: 2, status: 'completed'});
    expect(mockClient.rpc).toHaveBeenCalledWith('update_appointment', expect.objectContaining({
      p_appointment_id: 'record-1', p_expected_version: 1, p_status: 'completed',
    }));
  });
});

describe('Supabase health measurements', () => {
  const pressure: MeasurementInput = {
    type: 'blood pressure', value: 128, diastolic: 82, unit: 'mmHg', measuredAt: '2026-12-07T08:05:00Z',
  };
  const pressureRow = {
    ...metadata, measurement_type: 'blood_pressure', measured_at: pressure.measuredAt,
    value: null, systolic: 128, diastolic: 82, unit: 'mmHg',
  };

  it('maps repository value to systolic on write and maps systolic back for the view and chart', async () => {
    mockResult.mockResolvedValueOnce({data: pressureRow, error: null});
    await expect(measurements.create('profile-1', pressure)).resolves.toMatchObject(pressure);
    expect(mockQuery.insert).toHaveBeenCalledWith({
      profile_id: 'profile-1', measurement_type: 'blood_pressure', measured_at: pressure.measuredAt,
      value: null, systolic: 128, diastolic: 82, unit: 'mmHg',
    });
  });

  it.each([
    ['blood_glucose', 'blood glucose', 6.1, 'mmol/L'],
    ['weight', 'weight', 72.4, 'kg'],
  ] as [string, string, number, string][])('maps %s scalar records and reads newest first', async (measurement_type, type, value, unit) => {
    mockResult.mockResolvedValueOnce({
      data: [{...pressureRow, measurement_type, value, unit, systolic: null, diastolic: null}], error: null,
    });
    await expect(measurements.list('profile-1')).resolves.toEqual([expect.objectContaining({type, value, unit, diastolic: null})]);
    expect(mockQuery.eq).toHaveBeenCalledWith('profile_id', 'profile-1');
    expect(mockQuery.order).toHaveBeenCalledWith('measured_at', {ascending: false});
  });

  it('clears pressure fields when changing to a scalar type', async () => {
    const weight: MeasurementInput = {type: 'weight', value: 72.4, diastolic: null, unit: 'kg', measuredAt: pressure.measuredAt};
    mockResult.mockResolvedValueOnce({data: {id: 'record-1'}, error: null});
    mockClient.rpc.mockResolvedValueOnce({
      data: {...pressureRow, version: 2, measurement_type: 'weight', value: 72.4, systolic: null, diastolic: null, unit: 'kg'}, error: null,
    });
    await expect(measurements.update('profile-1', 'record-1', 1, weight)).resolves.toMatchObject({...weight, version: 2});
    expect(mockClient.rpc).toHaveBeenCalledWith('update_measurement', {
      p_measurement_id: 'record-1', p_expected_version: 1, p_measurement_type: 'weight',
      p_measured_at: pressure.measuredAt, p_value: 72.4, p_systolic: null, p_diastolic: null, p_unit: 'kg',
    });
  });

  it('preserves validation before writing an invalid reading', async () => {
    await expect(measurements.create('profile-1', {...pressure, diastolic: 82.5})).rejects.toMatchObject({code: 'validation'});
    expect(mockQuery.insert).not.toHaveBeenCalled();
  });
});

const versionedRepositories: [typeof appointments | typeof measurements, string][] = [
  [appointments, 'appointment'],
  [measurements, 'measurement'],
];

describe.each(versionedRepositories)('Supabase %s write isolation', (repository, noun) => {
  it('maps a missing or other-profile record to stale without invoking the RPC', async () => {
    mockResult.mockResolvedValueOnce({data: null, error: null});
    await expect(repository.remove('another-profile', 'record-1', 1)).rejects.toMatchObject({code: 'stale_record'});
    expect(mockQuery.eq).toHaveBeenNthCalledWith(1, 'profile_id', 'another-profile');
    expect(mockClient.rpc).not.toHaveBeenCalled();
  });

  it('passes the expected version and maps the server stale response through the shared mapper', async () => {
    mockResult.mockResolvedValueOnce({data: {id: 'record-1'}, error: null});
    mockClient.rpc.mockResolvedValueOnce({data: null, error: {message: 'stale_record'}});
    await expect(repository.remove('profile-1', 'record-1', 1)).rejects.toMatchObject({code: 'stale_record'});
    expect(mockClient.rpc).toHaveBeenCalledWith('delete_' + noun, {
      ['p_' + noun + '_id']: 'record-1', p_expected_version: 1,
    });
  });
});
