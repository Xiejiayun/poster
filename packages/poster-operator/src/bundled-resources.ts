import { BUILTIN_FONTS, verifyBuiltinPhoto, type LoadedPhotoResource, type PhotoResource } from '@unidocs/doctype-poster';
import { photos, fonts } from 'poster:bundled-assets';

function decode(base64: string, byteLength: number): Uint8Array {
  if (!Number.isInteger(byteLength) || byteLength < 1 || byteLength > 4 * 1024 * 1024 || base64.length !== Math.ceil(byteLength / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('内置资源编码或大小无效');
  const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
  if (bytes.length !== byteLength) throw new Error('内置资源字节长度不匹配');
  return bytes;
}

/** Static build catalog only: IDs never become URLs, filesystem paths or model-provided bytes. */
export async function readBuiltinPhoto(id: string): Promise<LoadedPhotoResource> {
  if (!Object.hasOwn(photos, id)) throw new Error('未知摄影素材：' + id);
  const { metadata, base64 } = photos[id];
  return verifyBuiltinPhoto(metadata as PhotoResource, decode(base64, metadata.byteLength));
}

export async function readWorkerBuiltinFontBytes(fontId: string): Promise<Uint8Array> {
  if (!Object.hasOwn(BUILTIN_FONTS, fontId)) throw new Error('未知内置字体：' + fontId);
  const identity = BUILTIN_FONTS[fontId], record = fonts[identity.digest];
  if (!record) throw new Error('缺少内置字体字节：' + fontId);
  const bytes = decode(record.base64, record.byteLength);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice().buffer))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (digest !== identity.digest) throw new Error('内置字体字节摘要不符：' + fontId);
  return bytes;
}
