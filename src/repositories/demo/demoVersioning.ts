// DEMONSTRATION DATA — see demoDatabase.ts.
import type { RecordMeta } from '../../models/common';
import { AppError } from '../../models/errors';

/**
 * Finds a record for a versioned change (edit or delete), as the backend's atomic
 * version check will (database contract §7.1). It throws `AppError('stale_record')`, and
 * so changes nothing, when:
 * - the record no longer exists (someone deleted it after it was opened),
 * - the expected version is not a whole number of 1 or more, or
 * - the record has been changed since it was opened (its version moved on).
 */
export function findForVersionedChange<T extends RecordMeta>(
  records: readonly T[],
  matches: (record: T) => boolean,
  expectedVersion: number,
): T {
  const record = records.find(matches);
  if (!record) throw new AppError('stale_record');
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new AppError('stale_record');
  if (record.version !== expectedVersion) throw new AppError('stale_record');
  return record;
}
