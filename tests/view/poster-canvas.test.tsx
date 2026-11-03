import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { create as createFont } from 'fontkit';
import { chromium, type Browser, type Page } from 'playwright';
import { BUILTIN_FONTS, elementBase, initialPosterScene, migratePosterSceneToV3, type LegacyPosterDraftScene as PosterDraftScene } from '@unidocs/doctype-poster';
import { BUILTIN_FONT_ASSETS } from '../../packages/view-poster/src/font-assets.js';

function scene(): PosterDraftScene {
  const value = initialPosterScene(2); value.pageSize = { width: 320, height: 240 };
  value.elements.left = { ...elementBase('Left', 60, 40, 20, 20), type: 'shape', kind: 'rect', fill: '#ff0000', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  value.elements.right = { ...elementBase('Right', 60, 40, 180, 90), type: 'shape', kind: 'rect', fill: '#0000ff', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  value.pages['page-1'].childIds = ['left', 'right'];
  value.pages['page-2'] = { name: 'Second page', background: '#ffffff', childIds: [] }; value.pageOrder.push('page-2');
  return value;
}

/** Real React, Konva, browser decoding and shared leases. Only the document
 * operation callback is a controlled fixture; Host integration is in E2E. */
describe('persistent PosterCanvas in a real browser', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
      import Konva from 'konva'; import {applyOperations, elementBase} from '@unidocs/doctype-poster';
      import {PosterCanvas} from './packages/view-poster/src/poster-canvas.tsx';
      import {resourceUsage,releaseUnusedPageResources} from './packages/view-poster/src/page-resources.ts';
      const container=document.createElement('div'); document.body.append(container);
      container.style.cssText='--ud-accent:#6846cc;--ud-canvas-selection:#8888ff44;--ud-bg-surface:#ffffff';
      let root,props,reference,callbackVersion=0,mode='reject';
      const events=[],errors=[],operations=[],selections=[],texts=[],images=[],history=[];
      const draw=()=>flushSync(()=>root.render(<PosterCanvas {...props}/>));
      const api=window.canvasTest={
        Konva,events,errors,operations,selections,texts,images,resourceUsage,releaseUnusedPageResources,
        get props(){return props}, get stage(){return Konva.stages[0]},
        node(id){return this.stage.findOne('#'+id)},
        mount(scene,bytes={}){
          root=createRoot(container); const hitTest={current:null};
          props={scene,bytes,pageId:'page-1',hitTest,interaction:{current:null},camera:{x:0,y:0,zoom:1},viewportSize:{width:640,height:480},
            drawing:null,snap:false,grid:false,selected:[],markerIds:[],readonly:false,
            onDraw:points=>events.push({stroke:points}),onSelect:ids=>selections.push({ids,version:callbackVersion}),
            onText:id=>texts.push(id),onImage:id=>images.push(id),onError:error=>errors.push(error),
            onResourceState:state=>events.push(state),onOperations:ops=>{
              operations.push(ops); if(mode==='throw')throw new Error('Rejected operation fixture');
              if(mode==='reject')return false;
              const next=applyOperations(props.scene,ops);history.push(props.scene);
              props={...props,scene:next};draw();return true;
            }};draw();
        },
        update(patch){props={...props,...patch};draw()},
        undo(){if(history.length){props={...props,scene:history.pop()};draw()}},
        setMode(value){mode=value},
        changeCallback(){const version=++callbackVersion;this.update({onSelect:ids=>selections.push({ids,version})})},
        unmount(){flushSync(()=>root.unmount())},
        mark(){reference={stage:this.stage,host:this.stage.container(),content:this.stage.content,
          nodes:new Map(this.stage.find('.poster-element').map(node=>[node.id(),node])),
          all:this.stage.find(()=>true).map(node=>node._id)}},
        identity(){return {stage:this.stage===reference.stage,host:this.stage.container()===reference.host,
          content:this.stage.content===reference.content,
          nodes:[...reference.nodes].filter(([id])=>this.node(id)).every(([id,node])=>this.node(id)===node),
          all:JSON.stringify(this.stage.find(()=>true).map(node=>node._id))===JSON.stringify(reference.all)}},
        fire(id,type,extra={}){this.node(id).fire(type,{evt:{shiftKey:false,altKey:false,button:0,...extra}},true)},
        info(id){const node=this.node(id);return {id:node._id,parent:node.getParent().id(),matrix:node.getTransform().getMatrix(),
          visible:node.isVisible(),draggable:node.draggable(),width:node.width(),height:node.height(),
          children:node.getChildren().map(child=>({id:child._id,type:child.getClassName(),name:child.name()}))}},
        photo(scene,id='photo'){
          const source=document.createElement('canvas');source.width=64;source.height=48;
          const context=source.getContext('2d');context.fillStyle='#22cc66';context.fillRect(0,0,64,48);
          const bytes=Uint8Array.from(atob(source.toDataURL('image/png').split(',')[1]),c=>c.charCodeAt(0));
          scene.assets.asset={width:64,height:48,byteLength:bytes.length,mediaType:'image/png'};
          scene.elements[id]={...elementBase('Photo',64,48,100,100),type:'image',assetId:'asset',fit:'contain',crop:{x:0,y:0,width:1,height:1}};
          scene.pages['page-1'].childIds.push(id);return {scene,bytes:{asset:bytes}};
        },
        gateDecode(){
          const decode=HTMLImageElement.prototype.decode;let resume;
          const gate=new Promise(resolve=>resume=resolve);
          HTMLImageElement.prototype.decode=async function(){await gate;return decode.call(this)};
          this.resumeDecode=()=>{HTMLImageElement.prototype.decode=decode;resume()};
        },
        failDecodeOnce(){const decode=HTMLImageElement.prototype.decode;
          HTMLImageElement.prototype.decode=function(){HTMLImageElement.prototype.decode=decode;return Promise.reject(new Error('Decode failed fixture'))}}
      };
      document.addEventListener('keydown',event=>{
        if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='z'){event.preventDefault();api.undo()}
      });`, resolveDir: root, sourcefile: 'poster-canvas-harness.tsx', loader: 'tsx' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    const modules = new Map<string, Uint8Array | string>([['/test.js', built.outputFiles[0].contents]]);
    const fontAsset = BUILTIN_FONT_ASSETS['dm-regular'], bytes = await readFile(resolve(root, 'packages/view-poster/assets/fonts', fontAsset.file)), font = createFont(bytes);
    if (!('characterSet' in font)) throw new Error('Expected one font');
    modules.set('/' + fontAsset.module, `export const base64=${JSON.stringify(bytes.toString('base64'))};export const characters=${JSON.stringify(font.characterSet)};`);
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      const content = modules.get(path); if (!content) { response.statusCode = 404; response.end(); return; }
      response.setHeader('Content-Type', 'text/javascript'); response.end(content);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 30000);
  beforeEach(async () => {
    failures.length = 0; page = await browser.newPage(); page.on('pageerror', error => failures.push(error.message));
    await page.goto(origin); await page.waitForFunction(() => !!(window as any).canvasTest);
  });
  afterEach(async () => { await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });
  const ready = () => page.waitForFunction(() => (window as any).canvasTest.events.at(-1)?.status === 'ready');
  const mount = async (value: PosterDraftScene) => { await page.evaluate(value => (window as any).canvasTest.mount(value), value); await ready(); };

  it('does not let a canceled tap prime the next press as a double tap', async () => {
    const value = scene(); value.fonts = { 'dm-regular': BUILTIN_FONTS['dm-regular'] };
    value.elements.left = { ...elementBase('Text', 120, 60, 20, 20), type: 'text', text: 'Tap', fontId: 'dm-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' }; await mount(value);
    const result = await page.evaluate(() => {
      const api = (window as any).canvasTest, handle = api.props.interaction.current;
      handle.suspend(); handle.resume(); api.fire('left', 'tap'); api.fire('left', 'dbltap'); const tail = api.texts.length;
      const press = () => api.stage.container().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      press(); api.fire('left', 'tap'); api.fire('left', 'dbltap'); const first = api.texts.length;
      press(); api.fire('left', 'tap'); api.fire('left', 'dbltap'); return { tail, first, second: api.texts.length };
    });
    expect(result).toEqual({ tail: 0, first: 0, second: 1 });
  });

  it('clips backgrounds and grids to each v3 actual page and preserves the Stage on default-only changes', async () => {
    const value = migratePosterSceneToV3(scene()); value.pageSize = { width: 900, height: 900 }; value.pages['page-2'].size = { width: 640, height: 180 };
    await mount(value);
    const result = await page.evaluate(() => {
      const api = (window as any).canvasTest; api.update({ grid: true }); api.mark();
      const current = api.props.scene; current.pageSize = { width: 1200, height: 1200 }; api.update({ scene: current }); const defaultIdentity = api.identity();
      const read = () => { const layer = api.stage.getLayers()[0], art = layer.getChildren()[0], background = art.getChildren()[0], grid = layer.getChildren()[1]; return { clip: [art.clipWidth(), art.clipHeight()], background: [background.width(), background.height()], grid: grid.getChildren().map((node: any) => node.points()) }; };
      const first = read(); api.update({ pageId: 'page-2' }); return { defaultIdentity, first, stageStable: api.identity().stage };
    });
    await ready();
    const second = await page.evaluate(() => { const layer = (window as any).canvasTest.stage.getLayers()[0], art = layer.getChildren()[0]; return { clip: [art.clipWidth(), art.clipHeight()], background: [art.getChildren()[0].width(), art.getChildren()[0].height()], grid: layer.getChildren()[1].getChildren().map((node: any) => node.points()) }; });
    expect(result.defaultIdentity).toEqual({ stage: true, host: true, content: true, nodes: true, all: true }); expect(result.stageStable).toBe(true);
    expect(result.first.clip).toEqual([320, 240]); expect(result.first.background).toEqual([320, 240]); expect(result.first.grid).toHaveLength(5);
    expect(second.clip).toEqual([640, 180]); expect(second.background).toEqual([640, 180]); expect(second.grid).toHaveLength(7);
    expect(second.grid).toContainEqual([100, 0, 100, 180]); expect(second.grid).toContainEqual([0, 100, 640, 100]);
  });

  it('keeps Stage, DOM containers and element nodes across camera, selection and current-prop updates', async () => {
    await mount(scene());
    const result = await page.evaluate(() => {
      const api = (window as any).canvasTest; api.mark();
      api.update({ camera: { x: 70, y: -30, zoom: 1.5 }, viewportSize: { width: 700, height: 500 }, selected: ['right'] });
      const identity = api.identity(), transformer = api.stage.findOne('Transformer');
      api.changeCallback(); api.fire('left', 'click', { shiftKey: true });
      const current = structuredClone(api.props.scene); current.elements.left.transform = [1, 0, 0, 1, 55, 33];
      current.elements.left.width = 80; current.elements.left.fill = '#00ff00'; api.update({ scene: current });
      return { identity, camera: [api.stage.x(), api.stage.y(), api.stage.scaleX(), api.stage.width(), api.stage.height()],
        selected: transformer.nodes().map((node: any) => node.id()), selection: api.selections.at(-1),
        stableAfterEdit: api.identity().nodes, element: api.info('left'), nodeCount: api.stage.find(() => true).length };
    });
    expect(result.identity).toEqual({ stage: true, host: true, content: true, nodes: true, all: true });
    expect(result.camera).toEqual([70, -30, 1.5, 700, 500]); expect(result.selected).toEqual(['right']);
    expect(result.selection).toEqual({ ids: ['right', 'left'], version: 1 }); expect(result.stableAfterEdit).toBe(true);
    expect(result.nodeCount).toBeGreaterThan(10);
    expect(result.element).toMatchObject({ matrix: [1, 0, 0, 1, 55, 33], width: 80 });
    // The transparent hit target is deliberately first after visual replacement.
    expect(await page.evaluate(() => (window as any).canvasTest.node('left').getChildren().some((node: any) => node.fill?.() === '#00ff00'))).toBe(true);
  });
  it('updates v4 blend mode on the persistent element wrapper and its actual Canvas pixels', async () => {
    const value = initialPosterScene(4); value.pages['page-1'].size = { width: 200, height: 140 }; value.pages['page-1'].background = '#40a0c0';
    value.elements.item = { ...elementBase('Blend sample', 160, 100, 20, 20), type: 'shape', kind: 'rect', blendMode: 'normal', fill: '#c04080', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 }; value.pages['page-1'].childIds = ['item'];
    await page.evaluate(value => (window as any).canvasTest.mount(value), value); await ready();
    const result = await page.evaluate(async () => {
      const api = (window as any).canvasTest; api.mark();
      const sample = () => { const layer = api.stage.getLayers()[0]; layer.draw(); return [...layer.getCanvas().getContext().getImageData(100, 70, 1, 1).data]; };
      const before = sample(), next = structuredClone(api.props.scene); next.elements.item.blendMode = 'multiply'; api.update({ scene: next });
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      return { before, after: sample(), operation: api.node('item').globalCompositeOperation(), sameNode: api.identity().nodes };
    });
    expect(result.before).toEqual([192, 64, 128, 255]); expect(result.after).toEqual([48, 40, 96, 255]); expect(result.operation).toBe('multiply'); expect(result.sameNode).toBe(true);
  });

  it('preserves surviving wrappers through nested reparent, ungroup and element type changes', async () => {
    const value = scene();
    value.elements.inner = { ...elementBase('Inner', 100, 80, 10, 10), type: 'group', childIds: ['left'] };
    value.elements.outer = { ...elementBase('Outer', 130, 110, 30, 30), type: 'group', childIds: ['inner'] };
    value.elements.other = { ...elementBase('Other', 150, 120, 100, 70), type: 'group', childIds: ['right'] };
    value.pages['page-1'].childIds = ['outer', 'other'];
    await mount(value);
    const before = await page.evaluate(() => {
      const api = (window as any).canvasTest; api.mark(); const left = api.info('left').id, inner = api.info('inner').id;
      const current = structuredClone(api.props.scene); current.elements.other.childIds.push('inner'); delete current.elements.outer;
      current.pages['page-1'].childIds = ['other']; api.update({ scene: current });
      return { left, inner, moved: api.info('inner'), stable: api.identity(), missingOuter: !api.node('outer') };
    });
    expect(before.moved).toMatchObject({ id: before.inner, parent: 'other' }); expect(before.stable.nodes).toBe(true); expect(before.missingOuter).toBe(true);
    const textScene = await page.evaluate(() => {
      const api = (window as any).canvasTest, current = structuredClone(api.props.scene);
      current.elements.other.childIds = ['right', 'left']; delete current.elements.inner;
      api.update({ scene: current }); return current;
    });
    textScene.fonts['dm-regular'] = BUILTIN_FONTS['dm-regular'];
    textScene.elements.left = { ...elementBase('Text', 80, 40, 10, 20), type: 'text', text: 'Hello', fontId: 'dm-regular', fontSize: 20, fill: '#000000', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
    await page.evaluate(value => (window as any).canvasTest.update({ scene: value }), textScene); await ready();
    const after = await page.evaluate(() => { const api = (window as any).canvasTest; api.fire('left', 'dblclick'); return { left: api.info('left'), texts: api.texts, identity: api.identity(), children: api.node('other').getChildren().filter((node: any) => node.hasName('poster-element')).map((node: any) => node.id()) }; });
    expect(after.left).toMatchObject({ id: before.left, parent: 'other' }); expect(after.left.children.some((node: any) => node.type === 'Text')).toBe(true);
    expect(after.texts).toEqual(['left']); expect(after.identity.nodes).toBe(true); expect(after.children).toEqual(['right', 'left']);
  });

  it('does not request hidden ancestor images and acquires them when the ancestor becomes visible', async () => {
    await page.evaluate(value => {
      const api = (window as any).canvasTest, photo = api.photo(value);
      photo.scene.elements.hidden = { name: 'Hidden', width: 200, height: 200, transform: [1, 0, 0, 1, 0, 0], opacity: 1, locked: false, hidden: true, type: 'group', childIds: ['photo'] };
      photo.scene.pages['page-1'].childIds = ['left', 'right', 'hidden']; api.mount(photo.scene); api.savedBytes = photo.bytes;
    }, scene()); await ready();
    const hidden = await page.evaluate(() => { const api = (window as any).canvasTest; api.mark(); return { info: api.info('photo'), usage: api.resourceUsage() }; });
    expect(hidden.info.visible).toBe(false); expect(hidden.info.children.some((node: any) => node.type === 'Image')).toBe(false); expect(hidden.usage.pinnedEntries).toBe(0);
    await page.evaluate(() => { const api = (window as any).canvasTest, current = structuredClone(api.props.scene); current.elements.hidden.hidden = false; api.update({ scene: current, bytes: api.savedBytes }); }); await ready();
    const visible = await page.evaluate(() => { const api = (window as any).canvasTest; api.fire('photo', 'dblclick'); return { info: api.info('photo'), stable: api.identity(), usage: api.resourceUsage(), images: api.images }; });
    expect(visible.info.visible).toBe(true); expect(visible.info.children.some((node: any) => node.type === 'Image')).toBe(true);
    expect(visible.stable.nodes).toBe(true); expect(visible.usage.pinnedEntries).toBe(1); expect(visible.images).toEqual(['photo']);
  });

  it('refreshes hidden text measurements after its font first becomes available', async () => {
    const value = scene(); value.fonts['dm-regular'] = BUILTIN_FONTS['dm-regular'];
    value.elements.left = { ...elementBase('Text', 75, 120, 10, 20), hidden: true, type: 'text', text: 'WWWWW iiiii WWWWW', fontId: 'dm-regular', fontSize: 24, fill: '#000000', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' };
    await mount(value);
    await page.evaluate(() => { const api = (window as any).canvasTest; api.mark(); const current = structuredClone(api.props.scene); current.elements.left.hidden = false; api.update({ scene: current }); }); await ready();
    const result = await page.evaluate(() => {
      const api = (window as any).canvasTest, node = api.node('left').findOne('Text'), fresh = new api.Konva.Text(node.getAttrs());
      const result = { actual: node.textArr, expected: fresh.textArr, width: node.getTextWidth(), expectedWidth: fresh.getTextWidth(), stable: api.identity().nodes };
      fresh.destroy(); return result;
    });
    expect(result.stable).toBe(true); expect(result.actual).toEqual(result.expected); expect(result.width).toBe(result.expectedWidth);
  });

  it('restores drag and resize visuals when document operations reject or throw', async () => {
    await mount(scene());
    const result = await page.evaluate(() => {
      const api = (window as any).canvasTest; api.update({ selected: ['left', 'right'] });
      const original = JSON.stringify(api.props.scene), before = [api.info('left'), api.info('right')];
      api.fire('left', 'dragstart'); api.node('left').position({ x: 70, y: 80 }); api.fire('left', 'dragmove'); api.fire('left', 'dragend');
      const drag = [api.info('left'), api.info('right')];
      api.setMode('throw'); api.fire('left', 'dragstart'); api.node('left').position({ x: 100, y: 110 }); api.fire('left', 'dragend');
      const throwingDrag = api.info('left');
      api.setMode('reject'); api.node('left').scale({ x: 1.5, y: 2 }); api.node('right').scale({ x: 2, y: 1.5 });
      api.stage.findOne('Transformer').fire('transformend'); const resize = [api.info('left'), api.info('right')];
      api.setMode('throw'); api.node('left').scale({ x: 2, y: 2 }); api.stage.findOne('Transformer').fire('transformend');
      return { before, drag, throwingDrag, resize, throwingResize: api.info('left'), errors: api.errors, operations: api.operations, unchanged: JSON.stringify(api.props.scene) === original };
    });
    expect(result.unchanged).toBe(true); expect(result.operations).toHaveLength(4);
    for (let index = 0; index < 2; index++) { expect(result.drag[index].matrix).toEqual(result.before[index].matrix); expect(result.resize[index].matrix).toEqual(result.before[index].matrix); }
    expect(result.throwingDrag.matrix).toEqual(result.before[0].matrix); expect(result.throwingResize.matrix).toEqual(result.before[0].matrix);
    expect(result.errors).toEqual(['Rejected operation fixture', 'Rejected operation fixture']);
  });

  async function prepareRealDrag(zoom: number, mode: string, multiple = false, leader = 'left') {
    const value = scene(); value.pageSize = { width: 1200, height: 1600 };
    value.pages['page-1'].background = '#ffffff';
    Object.assign(value.elements.left, { width: 160, height: 128, transform: [1, 0, 0, 1, 96, 96] });
    Object.assign(value.elements.right, { width: 160, height: 32, transform: [1, 0, 0, 1, 128, 272] });
    if (multiple) {
      value.elements.anchor = structuredClone(value.elements.right); value.pages['page-1'].childIds.push('anchor');
      value.elements.right = { ...elementBase('Rotated group', 120, 80), transform: [0, 1, -1, 0, 500, 96], type: 'group', childIds: ['child'] };
      value.elements.child = { ...elementBase('Nested follower', 50, 30, 20, 10), type: 'shape', kind: 'rect', fill: '#0000ff', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      value.elements['group-anchor'] = { ...elementBase('Group snap reference', 80, 32, 452, 320), type: 'shape', kind: 'rect', fill: '#0000ff', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
      value.pages['page-1'].childIds.push('group-anchor');
    }
    await mount(value);
    await page.evaluate(({ zoom, mode, multiple }) => {
      const api = (window as any).canvasTest;
      api.setMode(mode); api.update({ selected: multiple ? ['left', 'right', 'child'] : ['left'], snap: true, camera: { x: 20, y: 30, zoom } }); api.mark();
    }, { zoom, mode, multiple });
    const bounds = await page.locator('.poster-canvas canvas').boundingBox();
    if (!bounds) throw new Error('Canvas is not visible');
    return { x: bounds.x + 20 + (leader === 'child' ? 475 : 176) * zoom, y: bounds.y + 30 + (leader === 'child' ? 141 : 160) * zoom };
  }

  const realDragState = () => page.evaluate(async () => {
    // Let Konva's real batched draw finish; observe both its model and pixels.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const api = (window as any).canvasTest, canvas = document.querySelector<HTMLCanvasElement>('.poster-canvas canvas')!;
    const sample = (x: number, y = 128) => {
      const point = api.stage.getAbsoluteTransform().point({ x, y });
      return [...canvas.getContext('2d')!.getImageData(Math.floor(point.x * canvas.width / api.stage.width()), Math.floor(point.y * canvas.height / api.stage.height()), 1, 1).data];
    };
    return { matrix: api.info('left').matrix, scene: api.props.scene.elements.left.transform,
      center: sample(192), edge: sample(272), operations: api.operations.length, errors: [...api.errors], identity: api.identity(),
      follower: api.info('right').matrix, followerScene: api.props.scene.elements.right.transform,
      child: api.node('child') ? api.info('child').matrix : null, childScene: api.props.scene.elements.child?.transform ?? null,
      // Avoid both transform handles and the padded selection border: x=500
      // is outside the original blue block (460..490), inside the moved block
      // (492..522), and left of the restored border at x=507.06 at fit zoom.
      followerOld: sample(475, 126), followerNew: sample(500, 126), lastOperationIds: api.operations.at(-1)?.map((operation: any) => operation.elementId),
      dragging: api.stage.find('.poster-element').filter((node: any) => node.isDragging()).map((node: any) => node.id()), transformerDragging: api.stage.findOne('Transformer').isDragging() };
  });
  const expectMatrix = (actual: number[], expected: number[], detail?: string) => {
    expect(actual).toHaveLength(6);
    // Konva decomposes rotated transforms; allow only trigonometric rounding.
    expected.forEach((value, index) => expect(actual[index], detail).toBeCloseTo(value, 10));
  };

  it.each([1, .283125])('repeats real single-move drags after keyboard undo at zoom %s', async zoom => {
    const from = await prepareRealDrag(zoom, 'apply');
    for (let iteration = 0; iteration < 3; iteration++) {
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      try {
        await page.mouse.move(from.x + 32 * zoom, from.y);
        expect(await realDragState()).toMatchObject({ matrix: [1, 0, 0, 1, 128, 96], center: [255, 0, 0, 255], edge: [255, 0, 0, 255], operations: iteration });
      } finally { await page.mouse.up(); }
      expect(await realDragState()).toMatchObject({ scene: [1, 0, 0, 1, 128, 96], operations: iteration + 1, dragging: [], transformerDragging: false });
      // The fixture owns document history, while the actual keyboard and mouse
      // exercise the persistent Canvas and Konva's complete gesture lifecycle.
      await page.keyboard.press('Control+z');
      expect(await realDragState()).toMatchObject({ matrix: [1, 0, 0, 1, 96, 96], scene: [1, 0, 0, 1, 96, 96], center: [255, 0, 0, 255], edge: [255, 255, 255, 255],
        errors: [], identity: { stage: true, host: true, content: true, nodes: true } });
    }
  });

  it.each(['reject', 'throw'])('repeats real single-move drags after a %s rollback', async mode => {
    const from = await prepareRealDrag(.283125, mode);
    for (let iteration = 0; iteration < 3; iteration++) {
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      try {
        await page.mouse.move(from.x + 32 * .283125, from.y);
        expect(await realDragState()).toMatchObject({ matrix: [1, 0, 0, 1, 128, 96], edge: [255, 0, 0, 255], operations: iteration });
      } finally { await page.mouse.up(); }
      expect(await realDragState()).toMatchObject({ matrix: [1, 0, 0, 1, 96, 96], scene: [1, 0, 0, 1, 96, 96], center: [255, 0, 0, 255], edge: [255, 255, 255, 255],
        operations: iteration + 1, dragging: [], transformerDragging: false, errors: mode === 'throw' ? Array(iteration + 1).fill('Rejected operation fixture') : [], identity: { stage: true, host: true, content: true, nodes: true } });
    }
  });

  const multiDragCases = ['apply', 'reject', 'throw'].flatMap(mode => [1, 2].flatMap(moves => ['left', 'child'].map(leader => ({ mode, moves, leader }))));
  it.each(multiDragCases)('moves selected roots together from $leader with $moves real pointer moves and $mode commits', async ({ mode, moves, leader }) => {
    const zoom = .283125, from = await prepareRealDrag(zoom, mode, true, leader);
    for (let iteration = 0; iteration < 3; iteration++) {
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      try {
        for (let step = 1; step <= moves; step++) {
          await page.mouse.move(from.x + 32 * zoom * step / moves, from.y);
          // Both pointer positions snap to x=128 at this zoom. Selecting the
          // nested child as well must still move its group exactly once.
          const moved = await realDragState(), detail = JSON.stringify({ iteration, moved }); expectMatrix(moved.follower, [0, 1, -1, 0, 532, 96], detail); expectMatrix(moved.matrix, [1, 0, 0, 1, 128, 96], detail);
          expect(moved).toMatchObject({
            child: [1, 0, 0, 1, 20, 10], center: [255, 0, 0, 255], edge: [255, 0, 0, 255], followerOld: [255, 255, 255, 255], followerNew: [0, 0, 255, 255], operations: iteration });
        }
      } finally { await page.mouse.up(); }
      const committed = await realDragState();
      expect(committed).toMatchObject({ operations: iteration + 1, lastOperationIds: ['left', 'right'], childScene: [1, 0, 0, 1, 20, 10], dragging: [], transformerDragging: false });
      if (mode === 'apply') {
        expectMatrix(committed.scene, [1, 0, 0, 1, 128, 96]); expectMatrix(committed.followerScene, [0, 1, -1, 0, 532, 96]);
        await page.keyboard.press('Control+z');
      }
      const restored = await realDragState(); expectMatrix(restored.follower, [0, 1, -1, 0, 500, 96]); expectMatrix(restored.followerScene, [0, 1, -1, 0, 500, 96]);
      expect(restored).toMatchObject({ matrix: [1, 0, 0, 1, 96, 96], scene: [1, 0, 0, 1, 96, 96],
        child: [1, 0, 0, 1, 20, 10], childScene: [1, 0, 0, 1, 20, 10], center: [255, 0, 0, 255], edge: [255, 255, 255, 255], followerOld: [0, 0, 255, 255], followerNew: [255, 255, 255, 255],
        errors: mode === 'throw' ? Array(iteration + 1).fill('Rejected operation fixture') : [], identity: { stage: true, host: true, content: true, nodes: true } });
    }
  });

  it.each(['apply', 'reject'])('drags an Alt-selected child independently with %s commits', async mode => {
    const from = await prepareRealDrag(1, mode, true, 'child');
    await page.evaluate(() => { const api = (window as any).canvasTest; api.update({ onSelect: (ids: string[]) => api.update({ selected: ids }) }); });
    await page.keyboard.down('Alt');
    try { await page.mouse.click(from.x, from.y); } finally { await page.keyboard.up('Alt'); }
    expect(await page.evaluate(() => (window as any).canvasTest.props.selected)).toEqual(['child']);
    for (let iteration = 0; iteration < 3; iteration++) {
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      try {
        await page.mouse.move(from.x + 32, from.y);
        const moved = await realDragState(); expectMatrix(moved.child, [1, 0, 0, 1, 20, -22]); expectMatrix(moved.follower, [0, 1, -1, 0, 500, 96]);
        expect(moved).toMatchObject({ matrix: [1, 0, 0, 1, 96, 96], followerOld: [255, 255, 255, 255], followerNew: [0, 0, 255, 255], operations: iteration });
      } finally { await page.mouse.up(); }
      const committed = await realDragState();
      expect(committed).toMatchObject({ operations: iteration + 1, lastOperationIds: ['child'], scene: [1, 0, 0, 1, 96, 96], followerScene: [0, 1, -1, 0, 500, 96], dragging: [], transformerDragging: false });
      if (mode === 'apply') { expectMatrix(committed.childScene, [1, 0, 0, 1, 20, -22]); await page.keyboard.press('Control+z'); }
      const restored = await realDragState(); expectMatrix(restored.child, [1, 0, 0, 1, 20, 10]);
      expect(restored).toMatchObject({ childScene: [1, 0, 0, 1, 20, 10], followerOld: [0, 0, 255, 255], followerNew: [255, 255, 255, 255], errors: [], identity: { nodes: true } });
    }
  });

  it('retries an actual decode failure without recreating the Stage and releases the active lease on unmount', async () => {
    await page.evaluate(value => { const api = (window as any).canvasTest, photo = api.photo(value); api.failDecodeOnce(); api.mount(photo.scene, photo.bytes); api.mark(); }, scene());
    await page.getByRole('alert').waitFor(); expect(await page.getByRole('alert').textContent()).toContain('Decode failed fixture');
    await page.getByRole('button', { name: '重试加载' }).click(); await ready();
    const before = await page.evaluate(() => { const api = (window as any).canvasTest; return { identity: api.identity(), usage: api.resourceUsage(), hit: !!api.props.hitTest.current }; });
    expect(before.identity.stage && before.identity.host && before.identity.content).toBe(true); expect(before.usage.pinnedEntries).toBe(1); expect(before.hit).toBe(true);
    const after = await page.evaluate(() => { const api = (window as any).canvasTest; api.unmount(); api.releaseUnusedPageResources(); return { usage: api.resourceUsage(), hit: api.props.hitTest.current, stages: api.Konva.stages.length }; });
    expect(after).toMatchObject({ usage: { entries: 0, pinnedEntries: 0, retainedPixels: 0, reservedPixels: 0, sourceBytes: 0 }, hit: null, stages: 0 });
  });

  it('cancels stale page loads and pending unmounts without publishing stale resources or retaining leases', async () => {
    await page.evaluate(value => { const api = (window as any).canvasTest, photo = api.photo(value); api.gateDecode(); api.mount(photo.scene, photo.bytes); api.mark(); }, scene());
    await page.waitForFunction(() => (window as any).canvasTest.resourceUsage().activeDecodes === 1);
    await page.evaluate(() => (window as any).canvasTest.update({ pageId: 'page-2' })); await ready();
    await page.evaluate(() => (window as any).canvasTest.resumeDecode());
    await page.waitForFunction(() => (window as any).canvasTest.resourceUsage().activeDecodes === 0);
    const switched = await page.evaluate(() => { const api = (window as any).canvasTest; return { latest: api.events.at(-1), readyPages: api.events.filter((event: any) => event.status === 'ready').map((event: any) => event.pageId), identity: api.identity(), usage: api.resourceUsage(), nodes: api.stage.find('.poster-element').length }; });
    expect(switched.latest.pageId).toBe('page-2'); expect(switched.readyPages).toEqual(['page-2']); expect(switched.identity.stage).toBe(true); expect(switched.nodes).toBe(0); expect(switched.usage.pinnedEntries).toBe(0);
    await page.evaluate(() => { const api = (window as any).canvasTest; api.gateDecode(); api.update({ pageId: 'page-1' }); });
    await page.waitForFunction(() => (window as any).canvasTest.resourceUsage().activeDecodes === 1);
    await page.evaluate(() => { const api = (window as any).canvasTest; api.unmount(); api.resumeDecode(); });
    await page.waitForFunction(() => { const api = (window as any).canvasTest; return api.resourceUsage().activeDecodes === 0 && api.resourceUsage().reservedPixels === 0; });
    const after = await page.evaluate(() => { const api = (window as any).canvasTest; api.releaseUnusedPageResources(); return { usage: api.resourceUsage(), hit: api.props.hitTest.current, stages: api.Konva.stages.length }; });
    expect(after).toMatchObject({ usage: { entries: 0, pinnedEntries: 0, retainedPixels: 0, reservedPixels: 0, sourceBytes: 0 }, hit: null, stages: 0 });
  });
});
