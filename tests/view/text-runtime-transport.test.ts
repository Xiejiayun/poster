import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { buildBrowserTextRuntime, readTextRuntime } from '../../scripts/build-text-runtime.js';

declare global {
  interface Window {
    runtimePrepare: typeof import('../../packages/view-poster/src/v4-text-resources.js').prepareFontSource;
    runtimeCompiled: { byteLength: number; sha256: string }[];
    runtimeDigestCount: number;
    runtimeDigestFault: number;
  }
}

const root=resolve(import.meta.dirname,'../..');
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

describe('pinned WASM transport in an opaque-origin View sandbox',()=>{
  let temporary:string,server:Server|undefined,browser:Browser|undefined,page:Page,frame:Frame,origin:string;
  let compressedSource:string,rawSource:string,fontBytes:number[];
  let replacement:string|undefined,failDelivery=false;
  const requests:string[]=[],errors:string[]=[];
  let expected:{byteLength:number;sha256:string}[];

  beforeAll(async()=>{
    await mkdir(join(root,'.local'),{recursive:true});
    temporary=await mkdtemp(join(root,'.local/text-runtime-transport-'));
    await buildBrowserTextRuntime(root,temporary);
    compressedSource=await readFile(join(temporary,'text-runtime.mjs'),'utf8');
    const records=await readTextRuntime(root);
    expected=records.map(record=>({byteLength:record.bytes.length,sha256:sha(record.bytes)}));
    rawSource='export const modules='+JSON.stringify(Object.fromEntries(records.map(record=>[record.id,record.bytes.toString('base64')])))+';\n';
    fontBytes=Array.from(await readFile(join(root,'packages/view-poster/assets/fonts/DMSans-Regular.ttf')));
    const built=await build({absWorkingDir:root,stdin:{contents:`import {prepareFontSource} from './packages/view-poster/src/v4-text-resources.ts';window.runtimePrepare=prepareFontSource;`,resolveDir:root,sourcefile:'text-runtime-transport.ts'},bundle:true,write:false,platform:'browser',format:'esm',target:'es2024',conditions:['poster-source']});
    server=createServer((request,response)=>{
      response.setHeader('Access-Control-Allow-Origin','*');
      if(request.url==='/'){
        response.setHeader('Content-Type','text/html');
        response.end('<!doctype html><iframe sandbox="allow-scripts" src="/frame"></iframe>');return;
      }
      if(request.url==='/frame'){
        response.setHeader('Content-Type','text/html');response.end('<!doctype html><script type="module" src="/test.js"></script>');return;
      }
      response.setHeader('Content-Type','text/javascript');
      if(request.url==='/test.js'){response.end(built.outputFiles[0].contents);return;}
      if(request.url?.startsWith('/text-runtime.mjs')){
        requests.push(request.url);
        if(failDelivery){failDelivery=false;response.statusCode=503;response.end('Temporary module delivery failure');return;}
        const source=replacement??compressedSource;replacement=undefined;response.end(source);return;
      }
      response.statusCode=404;response.end();
    });
    await new Promise<void>(done=>server!.listen(0,'127.0.0.1',done));
    origin=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser=await chromium.launch({headless:true});
  },60000);

  beforeEach(async()=>{
    replacement=undefined;failDelivery=false;requests.length=0;errors.length=0;
    page=await browser!.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      window.runtimeCompiled=[];window.runtimeDigestCount=0;window.runtimeDigestFault=0;
      const digest=crypto.subtle.digest.bind(crypto.subtle),compile=WebAssembly.compile.bind(WebAssembly);
      crypto.subtle.digest=(...args)=>{
        window.runtimeDigestCount++;
        if(window.runtimeDigestFault===window.runtimeDigestCount){window.runtimeDigestFault=0;return Promise.resolve(new ArrayBuffer(32));}
        return digest(...args);
      };
      WebAssembly.compile=async source=>{
        const bytes=source instanceof ArrayBuffer?new Uint8Array(source):new Uint8Array(source.buffer,source.byteOffset,source.byteLength);
        const hash=[...new Uint8Array(await digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('');
        window.runtimeCompiled.push({byteLength:bytes.length,sha256:hash});
        return compile(source);
      };
    });
    await page.goto(origin);frame=page.frames().find(value=>value.url().endsWith('/frame'))!;
    await frame.waitForFunction(()=>!!window.runtimePrepare);
  });
  afterEach(async()=>{await page?.close();expect(errors).toEqual([]);});
  afterAll(async()=>{
    await browser?.close();if(server)await new Promise<void>(done=>server!.close(()=>done()));
    if(temporary){if(!resolve(temporary).startsWith(join(root,'.local')+sep))throw new Error('Invalid test cleanup path');await rm(temporary,{recursive:true,force:true});}
  });

  async function prepare(){return frame.evaluate(async input=>{
    const prepared=await window.runtimePrepare(Uint8Array.from(input));
    return {metadata:prepared.metadata,instance:prepared.instance,sourceBytes:Array.from(prepared.sourceBytes),origin:window.origin,compiled:window.runtimeCompiled};
  },fontBytes);}

  it('restores every exact WASM before compile, admits a real font, and caches the shared engine',async()=>{
    const first=await prepare(),again=await prepare();
    expect(first.origin).toBe('null');expect(first.compiled).toEqual(expected);expect(again).toEqual(first);
    expect(first.sourceBytes.length).toBeGreaterThan(0);expect(requests).toEqual(['/text-runtime.mjs']);
    expect(Buffer.byteLength(compressedSource)).toBeLessThan(4*1024*1024);
    // Measure real ZIP DEFLATE payload, not the uncompressed base64 source size.
    expect(deflateRawSync(rawSource,{level:9}).length-deflateRawSync(compressedSource,{level:9}).length).toBeGreaterThan(250_000);
  });

  it('retains the original raw fixture protocol with the same verified WASM',async()=>{
    replacement=rawSource;const result=await prepare();
    expect(result.compiled).toEqual(expected);expect(result.origin).toBe('null');
    expect(await frame.evaluate(()=>window.runtimeDigestCount)).toBe(expected.length);
  });

  it.each(['encoding','set','corrupt','truncated','raw-corrupt','delivery','raw-digest'] as const)('rejects %s failures for concurrent callers and retries a new module URL',async fault=>{
    const modules=JSON.parse(/export const modules=(.*);/.exec(compressedSource)![1]) as Record<string,string>;
    let message='';
    if(fault==='encoding'){replacement=compressedSource.replace('encoding="brotli"','encoding="unsupported"');message='传输编码无效';}
    if(fault==='set'){delete modules.codec;replacement='export const encoding="brotli";export const modules='+JSON.stringify(modules)+';';message='集合不匹配';}
    if(fault==='corrupt'){
      const bytes=Buffer.from(modules.harfbuzz,'base64');bytes[0]^=255;modules.harfbuzz=bytes.toString('base64');
      replacement='export const encoding="brotli";export const modules='+JSON.stringify(modules)+';';message='传输摘要不符';
    }
    if(fault==='truncated'){modules.harfbuzz=modules.harfbuzz.slice(0,-4);replacement='export const encoding="brotli";export const modules='+JSON.stringify(modules)+';';message='大小不符';}
    if(fault==='raw-corrupt'){
      const raw=JSON.parse(/export const modules=(.*);/.exec(rawSource)![1]) as Record<string,string>;
      const bytes=Buffer.from(raw.harfbuzz,'base64');bytes[0]^=255;raw.harfbuzz=bytes.toString('base64');
      replacement='export const modules='+JSON.stringify(raw)+';';message='模块摘要不符';
    }
    if(fault==='delivery')failDelivery=true;
    if(fault==='raw-digest'){await frame.evaluate(()=>{window.runtimeDigestFault=2;});message='模块摘要不符';}
    const failed=await frame.evaluate(async input=>{
      const values=await Promise.allSettled([window.runtimePrepare(Uint8Array.from(input)),window.runtimePrepare(Uint8Array.from(input))]);
      return {errors:values.map(value=>value.status==='rejected'?String(value.reason):''),compiled:window.runtimeCompiled};
    },fontBytes);
    expect(failed.errors.every(error=>!!error && error.includes(message))).toBe(true);expect(failed.compiled).toEqual([]);
    const result=await prepare();expect(result.compiled).toEqual(expected);
    expect(requests).toEqual(['/text-runtime.mjs','/text-runtime.mjs?retry=1']);
  });
});
