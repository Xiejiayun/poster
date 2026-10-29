import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importNativePoster, type PosterDraftSceneV1, type PosterFont } from '../../packages/doctype-poster/src/index.js';

const fixtureBytes = (path: string) => new Uint8Array(readFileSync(new URL(`../fixtures/v1/${path}`, import.meta.url)));
const fixtureJson = (path: string): unknown => JSON.parse(new TextDecoder().decode(fixtureBytes(path)));
type ImportOptions = NonNullable<Parameters<typeof importNativePoster>[1]>;
type ImportedNative = Awaited<ReturnType<typeof importNativePoster>>;
interface FrozenNative {
  format: 'unidocs-poster';
  version: 1;
  scene: PosterDraftSceneV1;
  assets: Record<string, { sha256: string; data: string }>;
}
const cases = [
  { path: 'native-v1.poster', assetId: 'fixture-photo-c', pageOrder: ['fixture-page-1', 'fixture-page-two'], elementCount: 30, fontCount: 8 },
  { path: 'component-v1.poster', assetId: 'asset-cdf1df80-7535-4bdb-9ade-dc818c76cc2a', pageOrder: ['page-1'], elementCount: 8, fontCount: 2 },
] as const;

// The expected scene comes from the frozen M1 file, while the media and font
// identities have independent captured files. No current exporter creates an oracle.
function readFrozen(path: string) {
  const bytes = fixtureBytes(path), source = JSON.parse(new TextDecoder().decode(bytes)) as FrozenNative;
  expect(source.format).toBe('unidocs-poster'); expect(source.version).toBe(1); expect(source.scene.schemaVersion).toBe(1);
  return { bytes, source };
}
function encodeEnvelope(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}
function v2Envelope(source: FrozenNative) {
  return { ...source, version: 2, scene: { ...source.scene, schemaVersion: 2 } };
}
function expectSameBytes(actual: Uint8Array, expected: Uint8Array) {
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
}
function expectPreservedContent(result: ImportedNative, source: FrozenNative, fixtureCase: typeof cases[number]) {
  expect({ ...result.scene, schemaVersion: 1 }).toEqual(source.scene);
  expect(result.scene.pageOrder).toEqual(fixtureCase.pageOrder);
  expect(Object.keys(result.scene.elements)).toEqual(Object.keys(source.scene.elements));
  expect(Object.keys(result.scene.elements)).toHaveLength(fixtureCase.elementCount);
  const fonts = fixtureJson('contracts/fonts.json') as Record<string, PosterFont>;
  expect(Object.keys(result.scene.fonts)).toHaveLength(fixtureCase.fontCount);
  expect(result.scene.fonts).toEqual(Object.fromEntries(Object.keys(source.scene.fonts).map(id => [id, fonts[id]])));
  expect(Object.values(result.scene.elements).find(element => element.type === 'text' && element.text.includes('café'))).toMatchObject({
    text: '中文与 café\nline two  /  2026', fontId: 'noto-regular', italic: true, underline: true,
    outline: { color: '#FFF8E8', width: 1.25 }, background: { color: '#FFF5DFCC', padding: 8, cornerRadius: 12 },
    shadow: { color: '#15201944', blur: 3, offsetX: 2, offsetY: 4 },
  });
  expect(Object.keys(result.assets)).toEqual([fixtureCase.assetId]);
  expectSameBytes(result.assets[fixtureCase.assetId], fixtureBytes('assets/coffee-still-life.jpg'));
}
async function expectRejectedUnchanged(bytes: Uint8Array, options: ImportOptions | undefined, error: RegExp) {
  const before = bytes.slice(), beforeOptions = options === undefined ? undefined : { ...options };
  await expect(importNativePoster(bytes, options)).rejects.toThrow(error);
  expectSameBytes(bytes, before); expect(options).toEqual(beforeOptions);
}

for (const fixtureCase of cases) describe(`frozen native migration: ${fixtureCase.path}`, () => {
  it.each([
    { name: 'without a target version', options: undefined },
    { name: 'with an explicit v1 target', options: { targetVersion: 1 as const } },
  ])('preserves the original v1 document $name', async ({ options }) => {
    const { bytes, source } = readFrozen(fixtureCase.path), before = bytes.slice();
    const imported = await importNativePoster(bytes, options);
    expect(imported.scene.schemaVersion).toBe(1);
    expectPreservedContent(imported, source, fixtureCase); expectSameBytes(bytes, before);
  });

  it('changes only schemaVersion when explicitly importing v1 into v2', async () => {
    const { bytes, source } = readFrozen(fixtureCase.path), before = bytes.slice();
    const imported = await importNativePoster(bytes, { targetVersion: 2 });
    expect(imported.scene.schemaVersion).toBe(2);
    expectPreservedContent(imported, source, fixtureCase); expectSameBytes(bytes, before);
  });

  it.each([
    { name: 'without a target version', options: undefined },
    { name: 'with an explicit v2 target', options: { targetVersion: 2 as const } },
  ])('preserves an independently constructed v2 envelope $name', async ({ options }) => {
    const { source } = readFrozen(fixtureCase.path), expected = v2Envelope(source);
    const bytes = encodeEnvelope(expected), before = bytes.slice();
    const imported = await importNativePoster(bytes, options);
    expect(imported.scene).toEqual(expected.scene); expect(imported.scene.schemaVersion).toBe(2);
    expectPreservedContent(imported, source, fixtureCase); expectSameBytes(bytes, before);
  });

  it('rejects v2 into a v1 target without returning a downgraded document or changing input', async () => {
    const { source } = readFrozen(fixtureCase.path);
    await expectRejectedUnchanged(encodeEnvelope(v2Envelope(source)), { targetVersion: 1 }, /新版海报不能导入旧版文档/);
  });

  it.each([0, 5, '1', null])('rejects unknown wrapper version %j atomically', async version => {
    const { source } = readFrozen(fixtureCase.path);
    await expectRejectedUnchanged(encodeEnvelope({ ...source, version }), { targetVersion: 2 }, /未知海报文件版本/);
  });

  it.each([0, 5, '1', null])('rejects unknown scene version %j atomically', async schemaVersion => {
    const { source } = readFrozen(fixtureCase.path);
    await expectRejectedUnchanged(encodeEnvelope({ ...source, scene: { ...source.scene, schemaVersion } }), { targetVersion: 2 }, /schemaVersion/);
  });

  it.each([{ version: 1, schemaVersion: 2 }, { version: 2, schemaVersion: 1 }])(
    'rejects wrapper v$version with scene v$schemaVersion instead of normalizing it', async ({ version, schemaVersion }) => {
      const { source } = readFrozen(fixtureCase.path);
      await expectRejectedUnchanged(encodeEnvelope({ ...source, version, scene: { ...source.scene, schemaVersion } }), { targetVersion: 2 }, /版本不一致/);
    },
  );

  it.each([0, 5, -1, '1', '2', null])('rejects unknown target version %j atomically', async targetVersion => {
    const { bytes } = readFrozen(fixtureCase.path);
    const options = { targetVersion } as unknown as ImportOptions;
    await expectRejectedUnchanged(bytes, options, /未知海报目标版本/);
  });
});
