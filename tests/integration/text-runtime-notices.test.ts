import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { buildOperator } from '../../scripts/build-operator.js';
import { buildBrowserTextRuntime, readTextRuntime, readTextRuntimeNotices, writeViewLicenses } from '../../scripts/build-text-runtime.js';

const root=resolve(import.meta.dirname,'../..'), runtime=join(root,'packages/doctype-poster/assets/text-runtime');
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

describe('licenses travel with actual text-runtime artifacts',()=>{
  let temporary:string;
  beforeAll(async()=>{await mkdir(join(root,'.local'),{recursive:true});temporary=await mkdtemp(join(root,'.local/runtime-notices-test-'));});
  afterAll(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});

  it('covers every retained native and M4 JavaScript notice with exact original bytes',async()=>{
    const records=await readTextRuntimeNotices(root);
    const files=['HarfBuzz-COPYING.txt','harfbuzzjs-LICENSE.txt','woff2-codec-LICENSE.txt','woff2-codec-NOTICES.md'];
    for(const directory of ['codec-licenses','toolchain-licenses','js-licenses'])files.push(...(await readdir(join(runtime,directory))).map(file=>`${directory}/${file}`));
    expect(records.map(record=>record.file).sort()).toEqual(files.sort());
    for(const record of records){const bytes=await readFile(join(runtime,record.file));expect(Buffer.from(record.text)).toEqual(bytes);expect(sha(bytes)).toBe(record.sha256);}
  });

  it('packages all notices and unchanged font licenses in the real View license asset',async()=>{
    const output=join(temporary,'view');await mkdir(output);
    await buildBrowserTextRuntime(root,output);await writeViewLicenses(root,output);
    const files=Object.fromEntries(await Promise.all((await readdir(output)).map(async file=>[file,await readFile(join(output,file))])));
    const archive=unzipSync(zipSync(files)), html=new TextDecoder().decode(archive['licenses.html']);
    const text=html.slice(html.indexOf('<pre>')+5,html.lastIndexOf('</pre>')).replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
    for(const record of await readTextRuntimeNotices(root)){expect(text).toContain(record.source);expect(text).toContain(record.text);}
    for(const file of ['NotoSansSC-OFL.txt','BodoniModa-OFL.txt','DMSans-OFL.txt','NotoSerifSC-OFL.txt'])expect(text).toContain(await readFile(join(root,'packages/view-poster/assets/fonts',file),'utf8'));
    expect(new TextDecoder().decode(archive['text-runtime.mjs'])).toContain('export const encoding="brotli";');
  });

  it('includes complete safe notices in executable worker.js and keeps every WASM sidecar unchanged',async()=>{
    const output=join(temporary,'worker');
    // The production builder writes its real entrypoint into this isolated
    // directory. Resolve local sources so this test does not require stale dist.
    await buildOperator(root,output,['poster-source']);
    const worker=await readFile(join(output,'worker.js'),'utf8'), end=worker.indexOf('// End Poster text runtime third-party notices');
    expect(worker.startsWith('// Poster text runtime third-party notices\n')).toBe(true);expect(end).toBeGreaterThan(0);
    const notices=worker.slice(0,end).replace(/^\/\/ /gm,'');
    for(const record of await readTextRuntimeNotices(root))expect(notices).toContain(record.text);
    expect(notices).toContain('*/'); // Upstream musl and Brotli headers remain intact.
    for(const record of await readTextRuntime(root))expect(await readFile(join(output,record.file))).toEqual(record.bytes);
    const map=JSON.parse(await readFile(join(output,'worker.js.map'),'utf8')) as {mappings:string};
    const firstMappedLine=map.mappings.split(';').findIndex(line=>line.length>0), bannerLines=worker.slice(0,end).split('\n').length;
    expect(firstMappedLine).toBeGreaterThanOrEqual(bannerLines);
  },30000);

  it('fails before shipping when a recorded notice is missing or changed',async()=>{
    const badRoot=join(temporary,'bad-root'), directory=join(badRoot,'packages/doctype-poster/assets/text-runtime');await mkdir(directory,{recursive:true});
    const inventory=JSON.parse(await readFile(join(runtime,'notices.json'),'utf8'));inventory.files=inventory.files.slice(0,1);
    await writeFile(join(directory,'notices.json'),JSON.stringify(inventory));
    await expect(readTextRuntimeNotices(badRoot)).rejects.toThrow();
    const record=inventory.files[0];await cp(join(runtime,record.file),join(directory,record.file));
    const bytes=await readFile(join(directory,record.file));bytes[0]^=1;await writeFile(join(directory,record.file),bytes);
    await expect(readTextRuntimeNotices(badRoot)).rejects.toThrow('Text runtime notice identity mismatch');
  });
});
