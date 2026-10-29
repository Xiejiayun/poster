import assert from 'node:assert/strict';

function record(value: unknown, label: string): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value), `Missing M3 ${label}`);
  return value as Record<string, unknown>;
}

function selectedType(registration: Record<string, unknown>, version: 1 | 3): string {
  const types = registration[`compatibleV${version}DocumentTypes`];
  assert(Array.isArray(types) && types.length > 0 && types.every(type => typeof type === 'string' && type.length > 0),
    `Missing M3 immutable v${version} registration`);
  return types[0];
}

export function assertM3MigrationDocumentIdentity(registrationValue: unknown, baselineValue: unknown, targetValue: unknown): void {
  const registration = record(registrationValue, 'registration');
  const baseline = record(baselineValue, 'v1 baseline document'), target = record(targetValue, 'v3 target document');
  const currentType = registration.documentType;
  assert(typeof currentType === 'string' && currentType.length > 0, 'Missing current v4 registration');
  // The compatibility E2E creates each old-schema document from the first
  // matching immutable registration; its v3 target is separate from main v4.
  const v1Type = selectedType(registration, 1), v3Type = selectedType(registration, 3);
  assert.notEqual(v1Type, currentType, 'M3 v1 registration must differ from current v4');
  assert.notEqual(v3Type, currentType, 'M3 v3 registration must differ from current v4');
  assert.notEqual(v1Type, v3Type, 'M3 v1 and v3 registrations must differ');
  assert.equal(baseline.documentType, v1Type, 'M3 baseline must use the selected immutable v1 registration');
  assert.equal(target.documentType, v3Type, 'M3 target must use the selected immutable v3 registration');
  for (const [label, document] of [['baseline', baseline], ['target', target]] as const) {
    assert(typeof document.documentId === 'string' && document.documentId.length > 0, `Missing M3 ${label} documentId`);
    assert(Number.isSafeInteger(document.version) && Number(document.version) >= 1, `Invalid M3 ${label} committed version`);
  }
  assert.notEqual(baseline.documentId, target.documentId, 'M3 baseline and target must be separate Host documents');
}
