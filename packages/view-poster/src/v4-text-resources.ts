import { assertPosterScene, clonePoster, type DraftFontSource, type LocalAssetBytes, type PosterDraftScene, type PosterSnapshot, type TextLayout } from '@unidocs/doctype-poster';
import { createTextEngine } from '@unidocs/doctype-poster/text-layout';
import manifest from '../../doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import { readBuiltinFontBytes, visiblePageElements } from './font-resources.js';
import decompress from 'brotli/decompress.js';
import builtinTransport from './builtin-text-runtime-transport.json' with { type: 'json' };

type Engine=Awaited<ReturnType<typeof createTextEngine>>;
let engineLoad:Promise<Engine>|undefined,retry=0,readyVersion=0;
const cache=new Map<string,{layout:TextLayout;commands:number}>();
let cachedCommands=0;
const MAX_CACHE_COMMANDS=500000,MAX_CACHE_ENTRIES=128;
/** Successful layout generation, readable without repeating font admission. */
export function v4TextReadyVersion():number {return readyVersion;}
function abort(signal?:AbortSignal):void {if(signal?.aborted)throw signal.reason??new DOMException('文字资源准备已取消','AbortError');}
function wait<T>(promise:Promise<T>,signal?:AbortSignal):Promise<T> {
  if(!signal)return promise;abort(signal);
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(signal.reason??new DOMException('文字资源准备已取消','AbortError'));
    signal.addEventListener('abort',stop,{once:true});
    void promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
  });
}
async function loadEngine():Promise<Engine> {
  if(!engineLoad){
    const path=`./text-runtime.mjs${retry?`?retry=${retry}`:''}`;
    const pending=(async()=>{
      const transported=await import(/* @vite-ignore */ path) as {encoding?:string;modules:Record<string,string>};
      if(transported.encoding!==undefined && transported.encoding!=='brotli')throw new Error('文字运行模块传输编码无效');
      if(!transported.modules || Object.keys(transported.modules).sort().join()!==manifest.modules.map(record=>record.id).sort().join())throw new Error('文字运行模块集合不匹配');
      if(transported.encoding==='brotli' && builtinTransport.runtimeIdentity!==manifest.identity)throw new Error('文字运行模块传输身份不符');
      const compiled:Record<string,WebAssembly.Module>={};
      for(const record of manifest.modules){
        const base64=transported.modules[record.id];
        const expected=(builtinTransport.modules as Record<string,{byteLength:number;sha256:string}>)[record.id];
        const byteLength=transported.encoding==='brotli'?expected?.byteLength:record.byteLength;
        if(!byteLength || typeof base64!=='string' || base64.length!==Math.ceil(byteLength/3)*4)throw new Error('文字运行模块大小不符：'+record.id);
        let bytes=Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
        if(bytes.length!==byteLength)throw new Error('文字运行模块大小不符：'+record.id);
        if(transported.encoding==='brotli'){
          const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('');
          if(digest!==expected.sha256)throw new Error('文字运行模块传输摘要不符：'+record.id);
          // The decoder has no hard window cap. Admit only these exact pinned
          // bytes before decoding; never pass user-controlled streams to it.
          bytes=Uint8Array.from(decompress(bytes));
        }
        const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('');
        if(bytes.length!==record.byteLength || digest!==record.sha256)throw new Error('文字运行模块摘要不符：'+record.id);
        compiled[record.id]=await WebAssembly.compile(bytes);
      }
      return createTextEngine({hb:compiled.harfbuzz,codec:compiled.codec,callbacks:compiled,identity:manifest.identity});
    })();
    const tracked=pending.catch(error=>{if(engineLoad===tracked){engineLoad=undefined;retry++;}throw error;});
    engineLoad=tracked;
  }
  return engineLoad;
}

/** Font upload and persistence share actual-byte admission, never FontFace metadata. */
export async function prepareFontSource(bytes:Uint8Array,expected?:DraftFontSource) {
  const owned=bytes.slice(),metadata=expected?structuredClone(expected):undefined;
  return (await loadEngine()).prepareFontSource(owned,metadata);
}
export async function validateFontSources(scene:PosterDraftScene|PosterSnapshot,bytes:LocalAssetBytes):Promise<void> {
  if(scene.schemaVersion!==4 || !Object.keys(scene.fontSources).length)return;
  // clonePoster preserves SDK SBlob values; bytes are owned before module loading.
  const owned=clonePoster(scene),resources=Object.fromEntries(Object.keys(scene.fontSources).map(id=>[id,bytes[id]?.slice()]));
  await (await loadEngine()).validateFontSources(owned,resources);
}

/** Only visible text requests fonts. Successful immutable layouts have a bounded
 * LRU; leases own their maps, and release never invalidates another consumer. */
export async function prepareV4TextResources(scene:PosterDraftScene,bytes:LocalAssetBytes,pageId?:string,options:{signal?:AbortSignal}={}) {
  abort(options.signal);assertPosterScene(scene);
  if(scene.schemaVersion!==4)throw new Error('共享文字资源只接受 v4 场景');
  const owned=clonePoster(scene),elements=visiblePageElements(owned,pageId).filter(item=>item.element.type==='text');
  const fontIds=new Set<string>();
  for(const {element} of elements)if(element.type==='text' && 'defaultStyle' in element){fontIds.add(element.defaultStyle.fontId);for(const run of element.runs)fontIds.add(run.style.fontId);}
  const layouts=new Map<string,TextLayout>();let released=false;
  if(!fontIds.size)return {key:'v4-empty',fontIds,readyVersion,layouts,release(){released=true;layouts.clear();}};
  const resources=Object.fromEntries(Object.keys(owned.fontSources).map(id=>[id,bytes[id]?.slice()]));
  const engine=await wait(loadEngine(),options.signal);abort(options.signal);
  // Do not race a resolved capability against abort: it must always be released.
  const fonts=await engine.resolveFontInstances(owned,resources,readBuiltinFontBytes,fontIds);
  try {
    abort(options.signal);
    for(const {id,element} of elements){
      if(element.type!=='text' || !('defaultStyle' in element))continue;
      const key=JSON.stringify([engine.engineVersion,fonts.key,element.text,element.defaultStyle,element.runs,element.paragraph,element.flow,element.width,element.height]);
      let entry=cache.get(key);
      if(entry){cache.delete(key);cache.set(key,entry);}
      else {
        const layout=engine.layoutText({element,fonts}),commands=layout.paths.reduce((sum,path)=>sum+path.commands.length,0);
        while(cache.size && (cache.size>=MAX_CACHE_ENTRIES || cachedCommands+commands>MAX_CACHE_COMMANDS)){const oldest=cache.keys().next().value!;cachedCommands-=cache.get(oldest)!.commands;cache.delete(oldest);}
        entry={layout,commands};cache.set(key,entry);cachedCommands+=commands;readyVersion++;
      }
      layouts.set(id,entry.layout);
    }
    abort(options.signal);
    return {key:JSON.stringify([...layouts].map(([id,layout])=>[id,layout.inputDigest])),fontIds,readyVersion,layouts:layouts as ReadonlyMap<string,TextLayout>,release(){if(released)return;released=true;layouts.clear();}};
  } finally {fonts.release();}
}
