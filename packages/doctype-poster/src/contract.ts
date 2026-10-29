import type { SValueSchema } from '@unidocs/protocol';
import { posterLimitsForVersion, type PosterSchemaVersion } from './model.js';
import * as legacy from './contract-v3.js';
import * as v4 from './contract-v4.js';
export { POSTER_CONTRACT_IDX, POSTER_ELEMENTS, readPosterLocation, type PosterLocationPayload, posterSnapshotSchemaV1, posterLocationSchemaV1, posterOperationSchemaV1, posterSnapshotSchemaV2, posterLocationSchemaV2, posterOperationSchemaV2 } from './contract-v3.js';
export { posterSnapshotSchema as posterSnapshotSchemaV3, posterLocationSchema as posterLocationSchemaV3, posterOperationSchema as posterOperationSchemaV3, posterElementSchema as posterElementSchemaV3 } from './contract-v3.js';
export { posterSnapshotSchema, posterLocationSchema, posterOperationSchema, posterElementSchema, posterAssetMetadataSchema, posterPaintSchema, posterPathGeometrySchema, posterInlineStyleSchema, posterFontInstanceSchema, posterFontSourceMetadataSchema } from './contract-v4.js';
export { posterSnapshotSchema as posterSnapshotSchemaV4, posterLocationSchema as posterLocationSchemaV4, posterOperationSchema as posterOperationSchemaV4, posterElementSchema as posterElementSchemaV4 } from './contract-v4.js';
export { initialPosterSnapshot } from './model.js';
export function posterSnapshotSchemaForVersion(version: PosterSchemaVersion): SValueSchema { posterLimitsForVersion(version); return version === 4 ? v4.posterSnapshotSchema : legacy.posterSnapshotSchemaForVersion(version); }
export function posterOperationSchemaForVersion(version: PosterSchemaVersion) { posterLimitsForVersion(version); return version === 4 ? v4.posterOperationSchema : legacy.posterOperationSchemaForVersion(version); }
export function posterLocationSchemaForVersion(version: PosterSchemaVersion): SValueSchema { posterLimitsForVersion(version); return version === 4 ? v4.posterLocationSchema : legacy.posterLocationSchemaForVersion(version); }
