import type { ExpectedStorageVersions, StorageVersionConflictError } from '@/utils/calculatorStorage'

/** 以冲突提示为边界，更新需要用户确认的版本。 */
export function packConflictExpected(
  previous: ExpectedStorageVersions,
  error: StorageVersionConflictError,
): ExpectedStorageVersions {
  const expected: ExpectedStorageVersions = { ...previous }
  for (const conflict of error.conflicts) {
    if (conflict.scope === 'store') expected.storeRevision = conflict.actual
    if (conflict.scope === 'draft') expected.draftRevision = conflict.actual
  }
  return expected
}
