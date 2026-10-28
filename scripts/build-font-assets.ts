import { deflateSync } from 'fflate';

/** Compress only the transport: registered bytes, character coverage and IDs stay unchanged. */
export function fontAssetModuleSource(bytes: Uint8Array, characters: readonly number[]): string {
  if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024) throw new RangeError('Built-in font exceeds the decoded 4 MiB limit');
  const base64 = Buffer.from(deflateSync(bytes, { level: 9 })).toString('base64');
  const source = `export const encoding="deflate";\nexport const byteLength=${bytes.byteLength};\nexport const base64=${JSON.stringify(base64)};\nexport const characters=${JSON.stringify(characters)};\n`;
  if (Buffer.byteLength(source) >= 4 * 1024 * 1024) throw new RangeError('Built-in font module must be smaller than 4 MiB');
  return source;
}
