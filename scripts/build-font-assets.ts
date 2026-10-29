import { deflateSync } from 'fflate';
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants } from 'node:zlib';
import transports from '../packages/view-poster/src/builtin-font-transport.json' with {type:'json'};

const encoded=new Map<string,Uint8Array>();
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

/** Compress only the transport: registered bytes, character coverage and IDs stay unchanged. */
export function fontAssetModuleSource(bytes: Uint8Array, characters: readonly number[]): string {
  if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024) throw new RangeError('Built-in font exceeds the decoded 4 MiB limit');
  const digest=sha(bytes),transport=(transports as Record<string,{rawByteLength:number;byteLength:number;sha256:string}>)[digest];
  let compressed=encoded.get(digest);
  if(!compressed){compressed=transport?brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:11,[constants.BROTLI_PARAM_MODE]:constants.BROTLI_MODE_FONT}}):deflateSync(bytes,{level:9});encoded.set(digest,compressed);}
  if(transport && (transport.rawByteLength!==bytes.length || compressed.length!==transport.byteLength || sha(compressed)!==transport.sha256))throw new Error('Built-in Brotli transport differs from reviewed manifest');
  const base64 = Buffer.from(compressed).toString('base64');
  const source = `export const encoding=${JSON.stringify(transport?'brotli':'deflate')};\nexport const byteLength=${bytes.byteLength};\nexport const base64=${JSON.stringify(base64)};\nexport const characters=${JSON.stringify(characters)};\n`;
  if (Buffer.byteLength(source) >= 4 * 1024 * 1024) throw new RangeError('Built-in font module must be smaller than 4 MiB');
  return source;
}
