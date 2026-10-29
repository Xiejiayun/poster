import { describe, expect, it } from 'vitest';
import { assertM3MigrationDocumentIdentity } from '../../scripts/m3-summary-identity.ts';

function evidence() {
  return {
    registration: { documentType: 'type-v4', compatibleV1DocumentTypes: ['type-v1', 'other-v1'], compatibleV3DocumentTypes: ['type-v3', 'other-v3'] },
    baseline: { documentId: 'document-v1', documentType: 'type-v1', version: 1 },
    target: { documentId: 'document-v3', documentType: 'type-v3', version: 1 },
  };
}

describe('M3 summary immutable migration identities under a v4 registration', () => {
  it('accepts the separate v1 source and v3 target selected by the compatibility E2E', () => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity(registration, baseline, target)).not.toThrow();
  });

  it.each(['type-v4', 'type-v1', 'other-v3', 'unregistered'])('rejects target type %s instead of accepting any registered type', documentType => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity(registration, baseline, { ...target, documentType })).toThrow('target must use the selected immutable v3');
  });

  it.each(['type-v4', 'type-v3', 'other-v1', 'unregistered'])('rejects source type %s instead of accepting any registered type', documentType => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity(registration, { ...baseline, documentType }, target)).toThrow('baseline must use the selected immutable v1');
  });

  it.each([undefined, null, [], [''], ['type-v3', null], 'type-v3'].map(types => ({ types })))('rejects missing or malformed v3 registration $types', ({ types: compatibleV3DocumentTypes }) => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity({ ...registration, compatibleV3DocumentTypes }, baseline, target)).toThrow('Missing M3 immutable v3 registration');
  });

  it.each([undefined, null, [], [''], ['type-v1', null], 'type-v1'].map(types => ({ types })))('rejects missing or malformed v1 registration $types', ({ types: compatibleV1DocumentTypes }) => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity({ ...registration, compatibleV1DocumentTypes }, baseline, target)).toThrow('Missing M3 immutable v1 registration');
  });

  it.each([1, 3] as const)('rejects a v%s registration aliasing main v4 even when its document agrees', version => {
    const { registration, baseline, target } = evidence();
    registration[`compatibleV${version}DocumentTypes`][0] = registration.documentType;
    (version === 1 ? baseline : target).documentType = registration.documentType;
    expect(() => assertM3MigrationDocumentIdentity(registration, baseline, target)).toThrow(`M3 v${version} registration must differ from current v4`);
  });

  it('rejects v1 and v3 registration aliases even when both documents agree', () => {
    const { registration, baseline, target } = evidence();
    registration.compatibleV3DocumentTypes[0] = target.documentType = baseline.documentType;
    expect(() => assertM3MigrationDocumentIdentity(registration, baseline, target)).toThrow('M3 v1 and v3 registrations must differ');
  });

  it.each([undefined, null, ''])('rejects missing main registration %j without falling back to an old type', documentType => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity({ ...registration, documentType }, baseline, target)).toThrow('Missing current v4 registration');
  });

  for (const role of ['baseline', 'target'] as const) {
    it.each([undefined, null, ''])('rejects an absent ' + role + ' document identity %j', documentId => {
      const value = evidence();
      expect(() => assertM3MigrationDocumentIdentity(value.registration,
        { ...value.baseline, ...(role === 'baseline' ? { documentId } : {}) },
        { ...value.target, ...(role === 'target' ? { documentId } : {}) })).toThrow(`Missing M3 ${role} documentId`);
    });

    it.each([undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'])('rejects an uncommitted or invalid ' + role + ' version %j', version => {
      const value = evidence();
      expect(() => assertM3MigrationDocumentIdentity(value.registration,
        { ...value.baseline, ...(role === 'baseline' ? { version } : {}) },
        { ...value.target, ...(role === 'target' ? { version } : {}) })).toThrow(`Invalid M3 ${role} committed version`);
    });
  }

  it('rejects a target claiming the same immutable Host document as its v1 source', () => {
    const { registration, baseline, target } = evidence();
    expect(() => assertM3MigrationDocumentIdentity(registration, baseline, { ...target, documentId: baseline.documentId })).toThrow('must be separate Host documents');
  });
});
