import { createWoff2CodecFromSource } from 'woff2-codec';
import { BUILTIN_FONTS_V4, type DraftFontSource, type UserFontInstance, type PosterDraftSceneV4, type PosterSnapshotV4 } from '../model-v4.js';
import type { LocalAssetBytes, PosterDraftScene, PosterSnapshot } from '../model.js';
import { assertPosterScene, assertPosterSnapshot } from '../validation.js';
import { createNativeHarfBuzz, type NativeFont } from './native-hb.js';
import { FONT_EMBEDDING_POLICY, MAX_SOURCE_BYTES, MAX_SFNT_BYTES, inspectSfnt, inspectWoff2Header, sourceFontFormat, type FontInspection } from './font-inspection.js';
import { canonical, digestBytes, freezeOwned } from './identity.js';

export interface TextEngineModules {
  hb:WebAssembly.Module;codec:WebAssembly.Module;callbacks:Readonly<Record<string,WebAssembly.Module>>;
  /** Loader-verified digest of the complete fixed module set. */
  identity:string;
}
export interface PreparedFontSource {
  metadata:DraftFontSource;
  instance:Omit<UserFontInstance,'sourceId'>;
  sourceBytes:Uint8Array;
  axes:Readonly<Record<string,number>>;
}
export interface ResolvedFontSet { readonly key:string;readonly fontIds:readonly string[];release():void }
export interface ResolvedFontAccess {
  sourceDigest:string;axes:Readonly<Record<string,number>>;upem:number;
  extents:NativeFont['extents'];style:'normal'|'italic';
  shape:NativeFont['shape'];outline:NativeFont['outline'];
}
type Source = {bytes:Uint8Array;metadata:DraftFontSource;inspection:FontInspection;sfntDigest:string};
type Instance = {source:Source;axes:Readonly<Record<string,number>>;style:'normal'|'italic'};
type Scene = PosterDraftSceneV4|PosterSnapshotV4;
type OwnedDeclarations={fonts:Scene['fonts'];fontSources:Record<string,DraftFontSource>;bytes:LocalAssetBytes};

/** Runtime-local, bounded caches contain immutable font data only. No Host I/O occurs here. */
export async function createFontService(modules:TextEngineModules) {
  if(!/^[a-f0-9]{64}$/.test(modules.identity)) throw new Error('字体模块来源摘要无效');
  const native=createNativeHarfBuzz(modules.hb,modules.callbacks);
  const codec=await createWoff2CodecFromSource(modules.codec,{maxInputBytes:MAX_SOURCE_BYTES,maxOutputBytes:MAX_SFNT_BYTES});
  const decoded=new Map<string,Uint8Array>(),fonts=new Map<string,{font:NativeFont;bytes:number}>();
  const admitted=new Map<string,Source>();
  const sets=new WeakMap<ResolvedFontSet,Map<string,Instance>>();
  let decodedBytes=0,fontBytes=0,sourceBytes=0,alive=true;
  const ensure=()=>{if(!alive)throw new Error('字体服务已经释放');};
  function rememberDecoded(digest:string,bytes:Uint8Array):void {
    const previous=decoded.get(digest);if(previous){decoded.delete(digest);decodedBytes-=previous.length;}
    while(decodedBytes+bytes.length>32*1024*1024 && decoded.size){const key=decoded.keys().next().value!;decodedBytes-=decoded.get(key)!.length;decoded.delete(key);}
    decoded.set(digest,bytes);decodedBytes+=bytes.length;
  }
  function decode(bytes:Uint8Array,format:ReturnType<typeof sourceFontFormat>):Uint8Array {
    if(format!=='woff2')return bytes;
    const expected=inspectWoff2Header(bytes),sfnt=codec.decode(bytes).data;
    if(sfnt.length!==expected)throw new Error('WOFF2声明的解码尺寸与实际输出不一致');
    return sfnt;
  }
  function sfntOf(source:Source):Uint8Array {
    const digest=source.metadata.digest,found=decoded.get(digest);
    if(found){decoded.delete(digest);decoded.set(digest,found);return found;}
    const bytes=decode(source.bytes,sourceFontFormat(source.bytes));
    if(digestBytes(bytes)!==source.sfntDigest)throw new Error('字体重复解码结果不一致');
    rememberDecoded(digest,bytes);return bytes;
  }
  function nativeOf(instance:Instance):NativeFont {
    ensure();const key=instance.source.metadata.digest+':'+canonical(instance.axes),found=fonts.get(key);
    if(found){fonts.delete(key);fonts.set(key,found);return found.font;}
    const sfnt=sfntOf(instance.source);
    while((fontBytes+sfnt.length>24*1024*1024 || fonts.size>=16) && fonts.size){const id=fonts.keys().next().value!,entry=fonts.get(id)!;entry.font.dispose();fontBytes-=entry.bytes;fonts.delete(id);}
    const font=native.createFont(sfnt,instance.axes);fonts.set(key,{font,bytes:sfnt.length});fontBytes+=sfnt.length;return font;
  }
  async function admit(bytes:Uint8Array,expected?:DraftFontSource):Promise<Source> {
    ensure();const owned=bytes.slice(),format=sourceFontFormat(owned),digest=digestBytes(owned);
    if(expected && (digest!==expected.digest || owned.length!==expected.byteLength || expected.mediaType!=='font/'+format))throw new Error('字体来源字节、摘要、长度或格式与记录不符');
    const cached=admitted.get(digest);
    if(cached){if(expected && canonical(expected.embedding)!==canonical(cached.metadata.embedding))throw new Error('字体实际嵌入权限与记录不符');admitted.delete(digest);admitted.set(digest,cached);return cached;}
    const sfnt=decode(owned,format),inspection=inspectSfnt(sfnt);
    const metadata:DraftFontSource={byteLength:owned.length,digest,mediaType:('font/'+format) as DraftFontSource['mediaType'],embedding:{fsType:inspection.fsType,policyVersion:FONT_EMBEDDING_POLICY}};
    if(expected && canonical(expected.embedding)!==canonical(metadata.embedding))throw new Error('字体实际嵌入权限与记录不符');
    const source:Source={bytes:owned,metadata:freezeOwned(metadata),inspection:freezeOwned(inspection),sfntDigest:digestBytes(sfnt)};
    rememberDecoded(digest,sfnt);
    const axes=Object.fromEntries(Object.entries(inspection.axes).map(([tag,axis])=>[tag,axis.default]));
    const font=nativeOf({source,axes,style:inspection.style});
    if(font.upem!==inspection.upem)throw new Error('字体原生度量与已验证头部不符');
    font.shape(' '); // This checks native face/metrics/shaping setup; each used glyph is checked again by layout.
    while(sourceBytes+owned.length>16*1024*1024 && admitted.size){const key=admitted.keys().next().value!;sourceBytes-=admitted.get(key)!.bytes.length;admitted.delete(key);}
    admitted.set(digest,source);sourceBytes+=owned.length;
    return source;
  }
  function publicSource(source:Source):PreparedFontSource {
    const {family,postscriptName,weight,style,axes}=source.inspection;
    return {metadata:structuredClone(source.metadata),sourceBytes:source.bytes.slice(),instance:{kind:'user',family,postscriptName,weight,style},axes:freezeOwned(Object.fromEntries(Object.entries(axes).map(([tag,axis])=>[tag,axis.default])))};
  }
  function checkInstance(instance:UserFontInstance,source:Source):void {
    for(const key of ['family','postscriptName','weight','style'] as const)if(instance[key]!==source.inspection[key])throw new Error('字体实例'+key+'与源文件默认实例不符');
  }
  function assertScene(scene:PosterDraftScene|PosterSnapshot):void {
    // Structural admission is still required when called outside PosterSession.
    const snapshot=Object.values(scene.assets).some(value=>'blob' in value) || (scene.schemaVersion===4 && Object.values(scene.fontSources).some(value=>'blob' in value));
    if(snapshot)assertPosterSnapshot(scene);else assertPosterScene(scene);
  }
  function ownDeclarations(scene:Scene,resources:LocalAssetBytes):OwnedDeclarations {
    assertScene(scene);
    // Validate branded SBlob values before taking the plain metadata snapshot.
    // No caller-owned table or byte array may cross an asynchronous boundary.
    const fontSources:Record<string,DraftFontSource>={},bytes:LocalAssetBytes={};
    for(const [id,source] of Object.entries(scene.fontSources)){
      const value=resources[id];if(!(value instanceof Uint8Array))throw new Error('缺少字体源文件：'+id);
      fontSources[id]={byteLength:source.byteLength,digest:source.digest,mediaType:source.mediaType,embedding:{...source.embedding}};bytes[id]=value.slice();
    }
    return {fonts:structuredClone(scene.fonts),fontSources,bytes};
  }
  async function admitScene(scene:OwnedDeclarations):Promise<Map<string,Source>> {
    const sources=new Map<string,Source>();
    for(const [id,metadata] of Object.entries(scene.fontSources))sources.set(id,await admit(scene.bytes[id],metadata));
    for(const instance of Object.values(scene.fonts))if(instance.kind==='user'){const source=sources.get(instance.sourceId);if(!source)throw new Error('缺少字体源声明：'+instance.sourceId);checkInstance(instance,source);}
    return sources;
  }
  return {
    identity:modules.identity,
    async prepareFontSource(bytes:Uint8Array,expected?:DraftFontSource):Promise<PreparedFontSource> {return publicSource(await admit(bytes,expected));},
    async validateFontSources(scene:PosterDraftScene|PosterSnapshot,resources:LocalAssetBytes):Promise<void> {ensure();if(scene.schemaVersion===4)await admitScene(ownDeclarations(scene,resources));},
    async resolveFontInstances(scene:Scene,resources:LocalAssetBytes,builtinReader:(fontId:string)=>Promise<Uint8Array>,requestedFontIds?:Iterable<string>):Promise<ResolvedFontSet> {
      ensure();const owned=ownDeclarations(scene,resources),requested=requestedFontIds?new Set(requestedFontIds):new Set(Object.keys(owned.fonts));
      for(const id of requested)if(!Object.hasOwn(owned.fonts,id))throw new Error('字体未声明：'+id);
      const sources=await admitScene(owned),instances=new Map<string,Instance>(),builtins=new Map<string,Source>();
      for(const [id,instance] of Object.entries(owned.fonts)) {
        if(!requested.has(id))continue;
        if(instance.kind==='user'){const source=sources.get(instance.sourceId)!;instances.set(id,{source,style:instance.style,axes:freezeOwned(Object.fromEntries(Object.entries(source.inspection.axes).map(([tag,axis])=>[tag,axis.default])))});}
        else {
          const known=BUILTIN_FONTS_V4[id];if(!known || canonical(known)!==canonical(instance))throw new Error('未知或被修改的内置字体身份：'+id);
          let source=builtins.get(known.digest);
          if(!source){source=await admit(await builtinReader(id));if(source.metadata.digest!==known.digest)throw new Error('内置字体字节摘要不符：'+id);builtins.set(known.digest,source);}
          const axes=Object.fromEntries(Object.entries(source.inspection.axes).map(([tag,axis])=>[tag,axis.default]));
          if(id==='noto-serif-regular' || id==='noto-serif-bold')axes.wght=known.weight;
          if((axes.wght??source.inspection.weight)!==known.weight || source.inspection.style!==known.style)throw new Error('内置字体实例与原始字节不符：'+id);
          instances.set(id,{source,axes:freezeOwned(axes),style:known.style});
        }
      }
      const fontIds=Object.freeze([...instances.keys()].sort()),key=digestBytes(new TextEncoder().encode(canonical(fontIds.map(id=>({id,digest:instances.get(id)!.source.metadata.digest,axes:instances.get(id)!.axes})))));
      ensure();
      const resolved:ResolvedFontSet=Object.freeze({key,fontIds,release(){sets.delete(resolved);}});sets.set(resolved,instances);return resolved;
    },
    access(set:ResolvedFontSet,id:string):ResolvedFontAccess {
      ensure();const instances=sets.get(set);if(!instances)throw new Error('字体集合未准入或已释放');const instance=instances.get(id);if(!instance)throw new Error('字体未准备：'+id);
      const font=nativeOf(instance);
      const current=()=>{ensure();if(sets.get(set)?.get(id)!==instance)throw new Error('字体集合未准入或已释放');return nativeOf(instance);};
      return {sourceDigest:instance.source.metadata.digest,axes:instance.axes,upem:font.upem,extents:{...font.extents},style:instance.style,shape:(...args)=>current().shape(...args),outline:(...args)=>current().outline(...args)};
    },
    assertResolved(set:ResolvedFontSet):void {ensure();if(!sets.has(set))throw new Error('字体集合未准入或已释放');},
    scriptOf:(codePoint:number)=>native.scriptOf(codePoint),
    resourceUsage(){return {sourceBytes,decodedBytes,fontBytes,sourceEntries:admitted.size,fontEntries:fonts.size};},
    dispose(){if(!alive)return;for(const {font} of fonts.values())font.dispose();fonts.clear();decoded.clear();admitted.clear();fontBytes=decodedBytes=sourceBytes=0;native.dispose();codec.dispose();alive=false;},
  };
}
export type FontService = Awaited<ReturnType<typeof createFontService>>;
