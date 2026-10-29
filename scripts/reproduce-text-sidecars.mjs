import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import manifest from '../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };

// Reproduce derived artifacts into ignored local output. Never rewrite the
// reviewed modules or their manifest as a side effect of a normal build.
const root = resolve(import.meta.dirname, '..');
const output = resolve(root, '.local/text-runtime-rebuild');
const require = createRequire(join(root, 'packages/doctype-poster/package.json'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = new Uint8Array(await readFile(require.resolve('woff2-codec/codec.wasm')));
assert.equal(sha(source), '722e8daff7f11f907f3e89bc656c17e7e56cbf1ecf75ea090d2a5b3ae13e63b9', 'Pinned published codec required');
const uleb = value => {
  const bytes = []; do { let byte = value & 127; value >>>= 7; if (value) byte |= 128; bytes.push(byte); } while (value);
  return bytes;
};
const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];
function readUleb(bytes, cursor) {
  let value = 0, shift = 0, byte;
  do { assert(cursor.offset < bytes.length && shift < 35); byte = bytes[cursor.offset++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
  return value;
}
const cursor = { offset: 8 }; let capped, memorySections = 0;
while (cursor.offset < source.length) {
  const begin = cursor.offset, id = source[cursor.offset++], length = readUleb(source, cursor), end = cursor.offset + length;
  assert(end <= source.length);
  if (id === 5) {
    memorySections++;
    assert.equal(readUleb(source, cursor), 1, 'One linear memory required');
    assert.equal(readUleb(source, cursor), 1, 'Explicit unshared min/max memory required');
    const minimum = readUleb(source, cursor), maximum = readUleb(source, cursor);
    assert.equal(maximum, 32768, 'Reviewed upstream 2 GiB maximum');
    assert.equal(cursor.offset, end); assert(minimum <= 1024);
    // Only the memory maximum changes: 1024 WASM pages = 64 MiB. All code,
    // tables, data and imports remain exactly as published by woff2-codec.
    const replacement = Uint8Array.from(section(5, [1, 1, ...uleb(minimum), ...uleb(1024)]));
    capped = new Uint8Array(begin + replacement.length + source.length - end);
    capped.set(source.subarray(0, begin)); capped.set(replacement, begin); capped.set(source.subarray(end), begin + replacement.length);
  }
  cursor.offset = end;
}
assert.equal(memorySections, 1); assert(capped && WebAssembly.validate(capped));
const generated = new Map([['codec', capped]]);
for (const signature of ['viiiffi', 'viiiffffi', 'viiiffffffi', 'viiii']) {
  const params = [...signature.slice(1)].map(type => { assert(type === 'i' || type === 'f'); return type === 'i' ? 0x7f : 0x7d; });
  // Import one function e.f with a fixed type, then export it as f. Worker
  // callbacks instantiate these pinned modules; they never compile a module.
  const bytes = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, ...uleb(params.length), ...params, 0]),
    ...section(2, [1, 1, 101, 1, 102, 0, 0]), ...section(7, [1, 1, 102, 0, 0])]);
  assert(WebAssembly.validate(bytes)); generated.set(signature, bytes);
}
await mkdir(output, { recursive: true });
for (const [id, bytes] of generated) {
  const record = manifest.modules.find(item => item.id === id); assert(record);
  assert.equal(bytes.length, record.byteLength); assert.equal(sha(bytes), record.sha256);
  await writeFile(join(output, record.file), bytes);
}
console.log(`Reproduced ${generated.size} modules with exact checked-in identities in ${output}`);
