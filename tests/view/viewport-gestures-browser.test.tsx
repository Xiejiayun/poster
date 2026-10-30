import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright';
import { dispatchCanvasTouch } from '../e2e/m7-canvas-gestures.ts';

/** Real React/Konva/PosterSession. Host persistence is explicitly a local fixture;
 * native multi-touch comes from Chromium CDP, not a physical touch device. */
describe('M7 canvas and path gesture ownership', () => {
  let server: Server, browser: Browser, page: Page, origin: string;
  const failures: string[] = [];
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import React,{useEffect,useRef,useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';import Konva from 'konva';
      import {initialPosterScene,elementBase,exportNativePoster} from '@unidocs/doctype-poster';
      import {PosterSession} from './packages/view-poster/src/session.ts';
      import {PosterCanvas} from './packages/view-poster/src/poster-canvas.tsx';
      import {useViewportCamera} from './packages/view-poster/src/use-viewport-camera.ts';
      import {PathEditorDialog} from './packages/view-poster/src/path-editor-dialog.tsx';
      import {exportRaster} from './packages/view-poster/src/render.ts';
      const scene=initialPosterScene(4);scene.pages['page-1'].size={width:400,height:300};scene.pages['page-2']={name:'Second',background:'#ffffff',childIds:[],size:{width:400,height:300}};scene.pageOrder.push('page-2');
      scene.elements.box={...elementBase('Box',100,80,40,50),type:'shape',kind:'rect',fill:'#ff0000',stroke:'transparent',strokeWidth:0,cornerRadius:0,blendMode:'normal'};scene.pages['page-1'].childIds=['box'];
      const reject=async()=>{throw new Error('Unsupported fixture Host call')};const host={saveDraft:async value=>({...value,updatedAt:new Date().toISOString()}),loadDraft:async()=>null,listDrafts:async()=>[],readBlob:reject,storeBlob:reject,commitVersion:reject,download:reject};
      const session=new PosterSession({host,scene,baseVersionIdx:3});let config={scope:'page-1',readonly:false,blocked:false,drawing:null,path:false,stale:false};const operations=[],strokes=[],applied=[];let render;
      const path={...elementBase('Path',200,100),type:'path',geometry:{kind:'bezier',subpaths:[{closed:false,nodes:[{anchor:[50,50],in:[20,50],out:[80,50],mode:'symmetric'},{anchor:[200,50],mode:'corner'}]}]},blendMode:'normal',fill:'transparent',stroke:'#223344',strokeWidth:4,fillRule:'nonzero',lineCap:'round',lineJoin:'round',miterLimit:4};
      function App(){const [,refresh]=useState(0),[selected,select]=useState(['box']),interaction=useRef(null),hit=useRef(null);useEffect(()=>session.subscribe(()=>refresh(n=>n+1)),[]);
        const navigation=useViewportCamera({width:400,height:300},config.blocked,false,p=>!!hit.current?.(p),{interaction,scope:config.scope});
        window.gestures.navigation=navigation;window.gestures.interaction=interaction;
        return <><button id="native" onClick={()=>window.gestures.nativeClicks++}>Native button</button><button id="hand" onClick={()=>navigation.setHand(v=>!v)} aria-pressed={navigation.hand}>Hand</button><input id="input"/><div id="viewport" ref={navigation.viewport} {...navigation.events} tabIndex={0} style={{width:640,height:480,position:'relative',touchAction:'none',overflow:'hidden'}}><div style={{position:'absolute',left:navigation.camera.x,top:navigation.camera.y}}><PosterCanvas scene={session.scene} bytes={session.bytes} pageId={config.scope} camera={navigation.camera} viewportSize={navigation.size} interaction={interaction} hitTest={hit} selected={selected} markerIds={[]} readonly={config.readonly||config.blocked} drawing={config.drawing} snap={false} grid={false} onDraw={points=>strokes.push(points)} onSelect={select} onText={()=>{}} onImage={()=>{}} onError={error=>{throw new Error(error)}} onResourceState={()=>{}} onOperations={ops=>{operations.push(ops);session.apply(ops);return true;}}/></div></div>{config.path&&<PathEditorDialog element={path} stale={config.stale} onApply={geometry=>applied.push(geometry)} onClose={()=>window.gestures.update({path:false})}/>}</>;
      }
      const container=document.createElement('div');container.style.cssText='--ud-accent:#6846cc;--ud-canvas-selection:#8888ff44;--ud-bg-surface:white';document.body.append(container);const root=createRoot(container);render=()=>flushSync(()=>root.render(<App/>));
      window.gestures={session,operations,strokes,applied,Konva,nativeClicks:0,update:patch=>{config={...config,...patch};render()},get stage(){return Konva.stages[0]},get node(){return this.stage.findOne('#box')},state(){return {scene:session.scene,dirty:session.dirty,undo:session.canUndo,redo:session.canRedo,version:session.baseVersionIdx,operations:operations.length,strokes:strokes.length}},async output(){return {native:Array.from(await exportNativePoster(session.scene,session.bytes)),png:Array.from(await exportRaster(session.scene,session.bytes,'png',1,'page-1'))}},unmount(){flushSync(()=>root.unmount());session.dispose()}};render();
    `, resolveDir: root, sourcefile: 'm7-gestures.tsx', loader: 'tsx' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => {
      if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); }
      else { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><style>body{margin:0}.poster-canvas{position:absolute}.bezier-preview{width:500px;height:300px}.m4-dialog{position:fixed;inset:10px;background:white;overflow:auto;z-index:5}.two-col{display:flex}input,button,select{min-height:32px}</style><script type="module" src="/test.js"></script>'); }
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => { failures.length = 0; page = await browser.newPage({ viewport: { width: 900, height: 800 }, hasTouch: true }); page.on('pageerror', error => failures.push(error.message)); await page.goto(origin); await page.waitForFunction(() => !!(window as any).gestures?.node); await page.locator('.canvas-loading').waitFor({ state: 'hidden' }); });
  afterEach(async () => { await page.evaluate(() => (window as any).gestures?.unmount()); await page.close(); expect(failures).toEqual([]); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server.close(() => done())); });
  const state = () => page.evaluate(() => (window as any).gestures.state());
  const camera = () => page.evaluate(() => (window as any).gestures.navigation.camera);
  const frame = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  async function location(x = 90, y = 90) { return page.evaluate(({ x, y }) => { const api = (window as any).gestures, camera = api.navigation.camera, rect = document.querySelector('#viewport')!.getBoundingClientRect(); return { x: rect.x + camera.x + x * camera.zoom, y: rect.y + camera.y + y * camera.zoom }; }, { x, y }); }
  async function touch(client: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: { id: number; x: number; y: number }[]) { await client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(point => ({ ...point, radiusX: 2, radiusY: 2, force: 1 })) }); await frame(); }
  async function synthetic(type: string, id: number, x: number, y: number) { await page.locator('#viewport').dispatchEvent(type, { pointerId: id, pointerType: 'touch', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true }); await frame(); }

  it('cancels a native one-finger drag before pinch, drains the remaining finger, and then commits one fresh drag', async () => {
    const initial = await state(), output = await page.evaluate(() => (window as any).gestures.output()), from = await location(), client = await page.context().newCDPSession(page);
    await page.evaluate(() => { const api = (window as any).gestures; api.originalStage = api.stage; api.originalNode = api.node; });
    await touch(client, 'touchStart', [{ id: 1, ...from }]); await touch(client, 'touchMove', [{ id: 1, x: from.x + 30, y: from.y }]);
    expect(await page.evaluate(() => (window as any).gestures.node.x())).toBeCloseTo(70);
    const beforePinch = await camera();
    await touch(client, 'touchStart', [{ id: 1, x: from.x + 30, y: from.y }, { id: 2, x: from.x + 90, y: from.y }]);
    expect(await page.evaluate(() => (window as any).gestures.node.x())).toBe(40);
    await touch(client, 'touchMove', [{ id: 1, x: from.x + 20, y: from.y + 20 }, { id: 2, x: from.x + 120, y: from.y + 20 }]);
    expect((await camera()).zoom).toBeGreaterThan(beforePinch.zoom);
    await touch(client, 'touchEnd', [{ id: 1, x: from.x + 20, y: from.y + 20 }]); const drained = await camera();
    await touch(client, 'touchMove', [{ id: 1, x: from.x + 60, y: from.y + 40 }]); expect(await camera()).toEqual(drained);
    await touch(client, 'touchEnd', []); expect(await state()).toEqual(initial); expect(await page.evaluate(() => (window as any).gestures.output())).toEqual(output);
    expect(await page.evaluate(() => { const api = (window as any).gestures; return [api.stage === api.originalStage, api.node === api.originalNode, api.stage.findOne('Transformer').isTransforming(), api.node.isDragging()]; })).toEqual([true, true, false, false]);
    const fresh = await location(); await touch(client, 'touchStart', [{ id: 3, ...fresh }]); await touch(client, 'touchMove', [{ id: 3, x: fresh.x + 20, y: fresh.y }]); await touch(client, 'touchEnd', []);
    expect(await state()).toMatchObject({ operations: 1, undo: true, dirty: true }); await page.evaluate(() => (window as any).gestures.session.undo()); expect(await state()).toMatchObject({ scene: initial.scene, dirty: false, undo: false, redo: true }); await client.detach();
  }, 30000);

  it('runs the matrix helper synthetic compatibility sequence without a ghost commit and accepts its next single-touch drag', async () => {
    const viewport = page.locator('#viewport'), initial = await state(), from = { id: 101, ...await location() }, moved = { ...from, x: from.x + 25 }, second = { id: 102, x: from.x + 80, y: from.y };
    await dispatchCanvasTouch(viewport, 'start', [from], [from]); await dispatchCanvasTouch(viewport, 'move', [moved], [moved]);
    expect(await page.evaluate(() => (window as any).gestures.node.x())).toBe(65);
    await dispatchCanvasTouch(viewport, 'start', [moved, second], [second]); expect(await page.evaluate(() => (window as any).gestures.node.x())).toBe(40);
    await dispatchCanvasTouch(viewport, 'end', [moved], [second]); await dispatchCanvasTouch(viewport, 'end', [], [moved]); expect(await state()).toEqual(initial);
    await dispatchCanvasTouch(viewport, 'start', [from], [from]); await dispatchCanvasTouch(viewport, 'move', [moved], [moved]); await dispatchCanvasTouch(viewport, 'end', [], [moved]); expect(await state()).toMatchObject({ operations: 1, dirty: true, undo: true });
  });

  it.each(['pointercancel', 'lostpointercapture', 'blur', 'hidden', 'modal', 'page', 'readonly'])('rolls back a live native drag on %s and retains the Stage', async reason => {
    const initial = await state(), from = await location(), client = await page.context().newCDPSession(page);
    await page.evaluate(() => { const api = (window as any).gestures; api.originalStage = api.stage; });
    await touch(client, 'touchStart', [{ id: 1, ...from }]); await touch(client, 'touchMove', [{ id: 1, x: from.x + 25, y: from.y }]);
    if (reason === 'pointercancel') await synthetic('pointercancel', 2, from.x, from.y);
    else if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else if (reason === 'hidden') await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); delete (document as any).hidden; });
    else if (reason === 'lostpointercapture') {
      // Touch has implicit capture before the camera takes over. Losing that
      // native target must cancel the delegated content gesture as well.
      await page.evaluate(() => { for (const node of document.querySelectorAll<HTMLElement>('#viewport, #viewport *')) for (let id = 1; id < 10; id++) if (node.hasPointerCapture(id)) node.releasePointerCapture(id); });
    } else await page.evaluate(reason => (window as any).gestures.update(reason === 'page' ? { scope: 'page-2' } : reason === 'modal' ? { blocked: true } : { readonly: true }), reason);
    await touch(client, 'touchEnd', []); expect(await state()).toEqual(initial); expect(await page.evaluate(() => { const api = (window as any).gestures; return api.stage === api.originalStage; })).toBe(true); await client.detach();
  });

  it('cancels a native Transformer resize on pinch and commits one fresh resize afterward', async () => {
    const initial = await state(), client = await page.context().newCDPSession(page);
    const control = () => page.evaluate(() => { const api = (window as any).gestures, box = api.stage.findOne('Transformer').findOne('.bottom-right').getClientRect({ skipStroke: true }), viewport = document.querySelector('#viewport')!.getBoundingClientRect(); return { x: viewport.x + box.x + box.width / 2, y: viewport.y + box.y + box.height / 2 }; });
    const from = await control(); await touch(client, 'touchStart', [{ id: 1, ...from }]); await touch(client, 'touchMove', [{ id: 1, x: from.x + 30, y: from.y + 24 }]);
    expect(await page.evaluate(() => (window as any).gestures.stage.findOne('Transformer').isTransforming())).toBe(true);
    expect(await page.evaluate(() => (window as any).gestures.node.scaleX())).not.toBe(1);
    await touch(client, 'touchStart', [{ id: 1, x: from.x + 30, y: from.y + 24 }, { id: 2, x: from.x + 80, y: from.y + 24 }]);
    expect(await page.evaluate(() => (window as any).gestures.node.scaleX())).toBe(1); await touch(client, 'touchEnd', []); expect(await state()).toEqual(initial);
    const fresh = await control(); await touch(client, 'touchStart', [{ id: 3, ...fresh }]); await touch(client, 'touchMove', [{ id: 3, x: fresh.x + 25, y: fresh.y + 20 }]); await touch(client, 'touchEnd', []);
    expect(await state()).toMatchObject({ operations: 1, undo: true, dirty: true }); await page.evaluate(() => (window as any).gestures.session.undo()); expect(await state()).toMatchObject({ scene: initial.scene, dirty: false }); await client.detach();
  });

  it('cancels marquee on pinch and completes a fresh stroke only on release, never on mouseleave', async () => {
    const initial = await state(), from = await location(240, 220), client = await page.context().newCDPSession(page);
    await touch(client, 'touchStart', [{ id: 1, ...from }]); await touch(client, 'touchMove', [{ id: 1, x: from.x - 100, y: from.y - 100 }]);
    await touch(client, 'touchStart', [{ id: 1, x: from.x - 100, y: from.y - 100 }, { id: 2, x: from.x + 10, y: from.y }]); await touch(client, 'touchEnd', []);
    expect(await page.evaluate(() => (window as any).gestures.stage.findOne('Transformer').nodes().map((node: any) => node.id()))).toEqual(['box']); expect(await state()).toEqual(initial);
    await page.evaluate(() => (window as any).gestures.update({ drawing: { color: '#000000', width: 4 } }));
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + 25, from.y + 10);
    await page.locator('.konvajs-content').dispatchEvent('mouseleave'); expect((await state()).strokes).toBe(0);
    await page.mouse.up(); expect((await state()).strokes).toBe(1); await client.detach();
  });

  it('cancels stroke and marquee previews on a second finger, suppresses third-finger tails, and allows read-only navigation', async () => {
    const initial = await state(); await page.evaluate(() => (window as any).gestures.update({ drawing: { color: '#000000', width: 4 } }));
    const from = await location(240, 200), client = await page.context().newCDPSession(page);
    await touch(client, 'touchStart', [{ id: 1, ...from }]); await touch(client, 'touchMove', [{ id: 1, x: from.x + 20, y: from.y }]);
    await touch(client, 'touchStart', [{ id: 1, x: from.x + 20, y: from.y }, { id: 2, x: from.x + 80, y: from.y }]);
    await touch(client, 'touchMove', [{ id: 1, x: from.x + 15, y: from.y }, { id: 2, x: from.x + 90, y: from.y }]);
    const beforeThird = await camera(); await touch(client, 'touchStart', [{ id: 1, x: from.x + 15, y: from.y }, { id: 2, x: from.x + 90, y: from.y }, { id: 3, x: from.x + 100, y: from.y + 30 }]);
    await touch(client, 'touchMove', [{ id: 1, x: from.x + 30, y: from.y }, { id: 2, x: from.x + 110, y: from.y }, { id: 3, x: from.x + 130, y: from.y + 30 }]); expect(await camera()).toEqual(beforeThird);
    await touch(client, 'touchEnd', []); expect(await state()).toEqual(initial);
    await page.evaluate(() => (window as any).gestures.update({ drawing: null, readonly: true }));
    await synthetic('pointerdown', 40, 320, 240); await synthetic('pointerdown', 41, 400, 240); const before = await camera(); await synthetic('pointermove', 41, 440, 260); expect(await camera()).not.toEqual(before);
    await synthetic('pointerup', 40, 320, 240); await synthetic('pointerup', 41, 440, 260); expect(await state()).toEqual(initial); await client.detach();
  });

  it('keeps native controls in charge of Space/H and gives hand arrows one camera owner', async () => {
    const initial = await state(); await page.locator('#native').focus(); await page.keyboard.press('Space'); expect(await page.evaluate(() => (window as any).gestures.nativeClicks)).toBe(1);
    await page.keyboard.press('h'); expect(await page.locator('#hand').getAttribute('aria-pressed')).toBe('false');
    await page.locator('#viewport').focus(); await page.keyboard.press('h'); expect(await page.locator('#hand').getAttribute('aria-pressed')).toBe('true'); const before = await camera(); await page.keyboard.press('ArrowRight'); expect((await camera()).x).toBe(before.x - 30); expect(await state()).toEqual(initial);
  });

  it.each([.05, .283125, 1, 4])('gives Transformer handles at least 44 CSS pixels of hit width at zoom %s', async zoom => {
    const hit = await page.evaluate(zoom => { const api = (window as any).gestures; api.navigation.setZoom(zoom); }, zoom); void hit; await frame();
    expect(await page.evaluate(() => { const api = (window as any).gestures; api.interaction.current.setPointerType('touch'); const anchor = api.stage.findOne('Transformer').findOne('.bottom-right'), rect = anchor.getClientRect({ skipStroke: true }), point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; return [-21, 21].map(dx => { const hit = api.stage.getIntersection({ x: point.x + dx, y: point.y }); return !!hit?.hasName('_anchor'); }); })).toEqual([true, true]);
  });

  async function pathPoint(part = 'anchor', id = '0:0') { return page.locator(`[data-path-point="${id}:${part}"]`).evaluate(node => { const circle = node as SVGCircleElement, matrix = circle.getScreenCTM()!, point = new DOMPoint(circle.cx.baseVal.value, circle.cy.baseVal.value).matrixTransform(matrix); return { x: point.x, y: point.y }; }); }
  async function pathPointer(type: string, id: number, point: { x: number; y: number }) { await page.locator('.bezier-preview').dispatchEvent(type, { pointerId: id, pointerType: 'touch', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: point.x, clientY: point.y, bubbles: true }); }
  it.each(['pointercancel', 'lostpointercapture', 'second', 'blur', 'stale'])('path %s rolls back only the active pointer transaction', async reason => {
    await page.evaluate(() => (window as any).gestures.update({ path: true })); await page.getByLabel('路径锚点X', { exact: true }).fill('70'); const from = await pathPoint();
    await pathPointer('pointerdown', 1, from); await pathPointer('pointermove', 99, { x: from.x + 80, y: from.y }); expect(await page.getByLabel('路径锚点X', { exact: true }).inputValue()).toBe('70');
    await pathPointer('pointermove', 1, { x: from.x + 40, y: from.y }); expect(Number(await page.getByLabel('路径锚点X', { exact: true }).inputValue())).toBeGreaterThan(70);
    if (reason === 'second') await pathPointer('pointerdown', 2, await pathPoint('out'));
    else if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else if (reason === 'stale') await page.evaluate(() => (window as any).gestures.update({ stale: true }));
    else await pathPointer(reason, 1, from);
    expect(await page.getByLabel('路径锚点X', { exact: true }).inputValue()).toBe('70'); expect(await page.evaluate(() => (window as any).gestures.applied)).toEqual([]);
    await pathPointer('pointerup', 1, from); await pathPointer('pointerup', 2, from);
  });

  it('offers both control handles through numeric fields, preserves symmetric coupling, and never creates an absent handle', async () => {
    await page.evaluate(() => (window as any).gestures.update({ path: true })); await page.getByLabel('路径编辑部位').selectOption('out'); await page.getByLabel('路径出控制柄X').fill('100'); await page.getByLabel('路径出控制柄Y').fill('80');
    await page.getByLabel('路径编辑部位').selectOption('in'); expect(await page.getByLabel('路径入控制柄X').inputValue()).toBe('0'); expect(await page.getByLabel('路径入控制柄Y').inputValue()).toBe('20');
    await page.getByLabel('路径节点', { exact: true }).selectOption('0:1'); expect(await page.getByLabel('路径入控制柄X').isDisabled()).toBe(true); expect(await page.getByRole('status').textContent()).toContain('不会自动添加');
    await page.getByRole('button', { name: '完成路径编辑', exact: true }).click(); const applied = await page.evaluate(() => (window as any).gestures.applied); expect(applied).toHaveLength(1); expect(applied[0].subpaths[0].nodes[0]).toMatchObject({ in: [0, 20], out: [100, 80] }); expect(applied[0].subpaths[0].nodes[1].in).toBeUndefined();
  });

  it('uses a 44px path touch target and preserves a completed drag across later cancellation', async () => {
    await page.evaluate(() => (window as any).gestures.update({ path: true })); const from = await pathPoint();
    await pathPointer('pointerdown', 1, { x: from.x, y: from.y + 21 }); await pathPointer('pointermove', 1, { x: from.x + 35, y: from.y }); await pathPointer('pointerup', 1, { x: from.x + 35, y: from.y });
    const edited = await page.getByLabel('路径锚点X', { exact: true }).inputValue(); expect(Number(edited)).toBeGreaterThan(50);
    const next = await pathPoint(); await pathPointer('pointerdown', 2, next); await pathPointer('pointermove', 2, { x: next.x + 30, y: next.y }); await pathPointer('pointercancel', 2, next);
    expect(await page.getByLabel('路径锚点X', { exact: true }).inputValue()).toBe(edited); await page.getByRole('button', { name: '完成路径编辑', exact: true }).click(); expect(await page.evaluate(() => (window as any).gestures.applied.length)).toBe(1);
  });
});
