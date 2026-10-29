import { createTextEngine } from '@unidocs/doctype-poster/text-layout';
import type { LocalAssetBytes, PosterDraftScene, PosterSnapshot } from '@unidocs/doctype-poster';
import manifest from '../../doctype-poster/assets/text-runtime/manifest.json' with {type:'json'};
import hb from '../../doctype-poster/assets/text-runtime/harfbuzz.wasm';
import codec from '../../doctype-poster/assets/text-runtime/codec.wasm';
import viiiffi from '../../doctype-poster/assets/text-runtime/viiiffi.wasm';
import viiiffffi from '../../doctype-poster/assets/text-runtime/viiiffffi.wasm';
import viiiffffffi from '../../doctype-poster/assets/text-runtime/viiiffffffi.wasm';
import viiii from '../../doctype-poster/assets/text-runtime/viiii.wasm';

let engine:ReturnType<typeof createTextEngine>|undefined;
/** workerd imports these as CompiledWasm. No dynamic compilation or threads. */
export function workerTextEngine() {
  if(!engine){const pending=createTextEngine({hb,codec,callbacks:{viiiffi,viiiffffi,viiiffffffi,viiii},identity:manifest.identity});const tracked=pending.catch(error=>{if(engine===tracked)engine=undefined;throw error;});engine=tracked;}
  return engine;
}
export async function validateWorkerFontSources(scene:PosterDraftScene|PosterSnapshot,bytes:LocalAssetBytes):Promise<void> {
  if(scene.schemaVersion===4 && Object.keys(scene.fontSources).length)await (await workerTextEngine()).validateFontSources(scene,bytes);
}
