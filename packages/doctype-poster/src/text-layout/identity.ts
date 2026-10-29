import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
export const digestBytes = (bytes:Uint8Array):string => bytesToHex(sha256(bytes));
export function canonical(value:unknown):string {
  if(value===null || typeof value!=='object') return JSON.stringify(value);
  if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Record<string,unknown>)[key])).join(',')+'}';
}
export function freezeOwned<T>(value:T):T {
  if(value && typeof value==='object' && !Object.isFrozen(value)) {for(const child of Object.values(value)) freezeOwned(child);Object.freeze(value);}
  return value;
}
