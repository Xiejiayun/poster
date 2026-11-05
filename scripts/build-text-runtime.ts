import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import manifest from '../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import transport from '../packages/view-poster/src/builtin-text-runtime-transport.json' with { type: 'json' };

const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
export const TEXT_RUNTIME_BROWSER_MODULE='text-runtime.mjs';
const FONT_LICENSES=['NotoSansSC-OFL.txt','BodoniModa-OFL.txt','DMSans-OFL.txt','NotoSerifSC-OFL.txt'];
interface RuntimeNotice { file:string; source:string; byteLength:number; sha256:string }
/** Preserve each upstream notice verbatim; neither builds nor Git may normalize it. */
export async function readTextRuntimeNotices(root:string) {
  const directory=join(root,'packages/doctype-poster/assets/text-runtime');
  const inventory=JSON.parse(await readFile(join(directory,'notices.json'),'utf8')) as {format:string;version:number;files:RuntimeNotice[]};
  if(inventory.format!=='poster-text-runtime-notices' || inventory.version!==1)throw new Error('Text runtime notices manifest mismatch');
  return Promise.all(inventory.files.map(async record=>{
    const bytes=await readFile(join(directory,record.file));
    if(bytes.length!==record.byteLength || sha(bytes)!==record.sha256)throw new Error('Text runtime notice identity mismatch: '+record.file);
    return {...record,text:bytes.toString('utf8')};
  }));
}
// Line comments safely carry upstream block-comment delimiters. Preserve all
// original newline sequences; the banner is sent in the actual executable.
export async function textRuntimeLicenseBanner(root:string):Promise<string> {
  const notices=await readTextRuntimeNotices(root);
  const text=notices.map(record=>`${record.file}\nSource: ${record.source}\n\n${record.text}`).join('\n\n');
  return '// Poster text runtime third-party notices\n'+text.split(/(\r\n|[\r\n\u2028\u2029])/).map((part,index)=>index%2?part:'// '+part).join('')+'\n// End Poster text runtime third-party notices';
}
/** This is the actual View asset, included in the registered ZIP by build.ts. */
export async function writeViewLicenses(root:string,output:string):Promise<void> {
  const fonts=await Promise.all(FONT_LICENSES.map(async file=>`${file}\n\n${await readFile(join(root,'packages/view-poster/assets/fonts',file),'utf8')}`));
  const notices=await readTextRuntimeNotices(root);
  const illustrations=await readFile(join(root,'packages/view-poster/assets/photos/AUTUMN.md'),'utf8');
  const text=[...fonts,...notices.map(record=>`${record.file}\nSource: ${record.source}\n\n${record.text}`),illustrations].join('\n\n');
  await writeFile(join(output,'licenses.html'),'<!doctype html><meta charset="utf-8"><title>Poster third-party licenses</title><pre>'+text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</pre>');
}
/** Fail a build if a checked-in module changes without an explicit manifest update. */
export async function readTextRuntime(root:string) {
  if(sha(JSON.stringify(manifest.modules))!==manifest.identity)throw new Error('Text runtime manifest identity mismatch');
  return Promise.all(manifest.modules.map(async record=>{
    const bytes=await readFile(join(root,'packages/doctype-poster/assets/text-runtime',record.file));
    if(bytes.length!==record.byteLength || sha(bytes)!==record.sha256)throw new Error('Text runtime module identity mismatch: '+record.id);
    return {...record,bytes};
  }));
}
export async function buildBrowserTextRuntime(root:string,output:string):Promise<void> {
  const modules=await readTextRuntime(root);
  if(transport.runtimeIdentity!==manifest.identity || Object.keys(transport.modules).sort().join()!==modules.map(record=>record.id).sort().join())throw new Error('Text runtime transport manifest mismatch');
  const encoded=modules.map(record=>{
    const expected=(transport.modules as Record<string,{byteLength:number;sha256:string}>)[record.id];
    const bytes=brotliCompressSync(record.bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:11}});
    if(bytes.length!==expected.byteLength || sha(bytes)!==expected.sha256)throw new Error('Text runtime Brotli transport differs from reviewed manifest: '+record.id);
    return [record.id,bytes.toString('base64')];
  });
  // Only transport changes; workers and the layout identity retain the original WASM.
  const source='export const encoding="brotli";\nexport const modules='+JSON.stringify(Object.fromEntries(encoded))+';\n';
  if(Buffer.byteLength(source)>4*1024*1024)throw new Error('Text runtime browser module exceeds Host file limit');
  await writeFile(join(output,TEXT_RUNTIME_BROWSER_MODULE),source);
}
export async function copyWorkerTextRuntime(root:string,output:string):Promise<void> {
  await mkdir(output,{recursive:true});
  for(const record of await readTextRuntime(root))await writeFile(join(output,record.file),record.bytes);
  await cp(join(root,'packages/doctype-poster/assets/text-runtime/manifest.json'),join(output,'text-runtime-manifest.json'));
}
/** Bind the executable JS and every imported native module, in stable order. */
export async function workerArtifactDigest(root:string):Promise<string> {
  const directory=join(root,'packages/poster-operator/dist/worker');
  const entries=[{file:'worker.js',sha256:sha(await readFile(join(directory,'worker.js')))}];
  for(const record of await readTextRuntime(root)){
    const bytes=await readFile(join(directory,record.file));
    if(sha(bytes)!==record.sha256)throw new Error('Worker sidecar differs from pinned runtime: '+record.file);
    entries.push({file:record.file,sha256:record.sha256});
  }
  return sha(JSON.stringify(entries));
}
