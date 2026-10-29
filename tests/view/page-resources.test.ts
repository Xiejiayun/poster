import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type Konva from 'konva';
import type { LocalAssetBytes, PosterDraftScene } from '../../packages/doctype-poster/src/index.js';

interface Fixture { scene: PosterDraftScene; bytes: LocalAssetBytes }
declare global {
  interface Window {
    pageResources: typeof import('../../packages/view-poster/src/page-resources.js');
    resourceRenderer: typeof import('../../packages/view-poster/src/render.js');
    resourceKonva: typeof Konva;
    makeResourceFixture(colors?: string[], adjusted?: boolean): Fixture;
    imageProbe: { calls: number; active: number; maximum: number; blocked: boolean; failOnce: boolean; release(): void };
  }
}
const emptyUsage = { retainedPixels: 0, reservedPixels: 0, scratchPixels: 0, sourceBytes: 0, activeDecodes: 0, queuedDecodes: 0, entries: 0, pinnedEntries: 0 };

describe('shared page image resources in Chromium', () => {
  let server: Server | undefined, browser: Browser | undefined, page: Page, origin: string;
  beforeAll(async () => {
    const root = resolve(import.meta.dirname, '../..');
    const built = await build({ absWorkingDir: root, stdin: { contents: `
      import * as resources from './packages/view-poster/src/page-resources.ts';
      import * as render from './packages/view-poster/src/render.ts';
      import Konva from 'konva';
      import {initialPosterScene, elementBase} from '@unidocs/doctype-poster';
      window.pageResources=resources; window.resourceRenderer=render; window.resourceKonva=Konva;
      window.makeResourceFixture=(colors=['#204060'],adjusted=false)=>{
        const scene=initialPosterScene(3), bytes={};
        for(let index=0;index<colors.length;index++){
          const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;
          const context=canvas.getContext('2d');context.fillStyle=colors[index];context.fillRect(0,0,4,4);
          const content=Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]),character=>character.charCodeAt(0));
          const assetId='asset-'+index,id='element-'+index;
          bytes[assetId]=content;scene.assets[assetId]={width:4,height:4,mediaType:'image/png',byteLength:content.length};
          scene.elements[id]={...elementBase('Image '+index,4,4,index*8,0),type:'image',assetId,fit:'cover',crop:{x:0,y:0,width:1,height:1},
            ...(adjusted?{adjustments:{brightness:.1,contrast:0,saturation:0,grayscale:false}}:{})};
          scene.pages['page-1'].childIds.push(id);
        }
        return {scene,bytes};
      };`, resolveDir: root, sourcefile: 'page-resources-test.ts' }, bundle: true, write: false, platform: 'browser', format: 'esm', target: 'es2024', conditions: ['poster-source'] });
    server = createServer((request, response) => {
      if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><script type="module" src="/test.js"></script>'); return; }
      if (request.url === '/test.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(built.outputFiles[0].contents); return; }
      response.statusCode = 404; response.end();
    });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60000);
  beforeEach(async () => {
    page = await browser!.newPage();
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode, waiting: (() => void)[] = [];
      window.imageProbe = { calls: 0, active: 0, maximum: 0, blocked: false, failOnce: false,
        release() { this.blocked = false; for (const resolve of waiting.splice(0)) resolve(); } };
      HTMLImageElement.prototype.decode = async function () {
        const probe = window.imageProbe; probe.calls++; probe.active++; probe.maximum = Math.max(probe.maximum, probe.active);
        try {
          if (probe.blocked) await new Promise<void>(resolve => waiting.push(resolve));
          if (probe.failOnce) { probe.failOnce = false; throw new Error('Injected image decode failure'); }
          await decode.call(this);
        } finally { probe.active--; }
      };
    });
    await page.goto(origin); await page.waitForFunction(() => !!window.pageResources);
  });
  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); if (server) await new Promise<void>(done => server!.close(() => done())); });

  it('keeps content keys stable across transforms and equal byte copies but detects in-place byte changes', async () => {
    const result = await page.evaluate(() => {
      const api = window.pageResources, { scene, bytes } = window.makeResourceFixture();
      const original = api.pageResourceKey(scene, bytes, 'page-1'); scene.elements['element-0'].transform[4] += 40;
      const transformed = api.pageResourceKey(scene, bytes, 'page-1'); bytes['asset-0'] = Uint8Array.from(bytes['asset-0']);
      const copied = api.pageResourceKey(scene, bytes, 'page-1'); bytes['asset-0'][bytes['asset-0'].length - 1] ^= 1;
      const mutated = api.pageResourceKey(scene, bytes, 'page-1'); bytes['asset-0'][bytes['asset-0'].length - 1] ^= 1;
      const restored = api.pageResourceKey(scene, bytes, 'page-1'); api.releaseUnusedPageResources();
      return { original, transformed, copied, mutated, restored, usage: api.resourceUsage() };
    });
    expect(result.transformed).toBe(result.original); expect(result.copied).toBe(result.original);
    expect(result.mutated).not.toBe(result.original); expect(result.restored).toBe(result.original); expect(result.usage).toEqual(emptyUsage);
  });

  it('exports one owned mixed-page input even when public page geometry and image bytes change during decode', async () => {
    const result = await page.evaluate(async () => {
      const { scene, bytes } = window.makeResourceFixture(['#204060']);
      if (scene.schemaVersion !== 3) throw new Error('Expected v3');
      scene.pageSize = { width: 1000, height: 1000 }; scene.pages['page-1'].size = { width: 320, height: 240 };
      window.imageProbe.blocked = true;
      const pending = window.resourceRenderer.exportRaster(scene, bytes, 'png', 1, 'page-1');
      while (!window.imageProbe.active) await new Promise(resolve => setTimeout(resolve, 5));
      scene.pages['page-1'].size.width = 700; scene.pages['page-1'].size.height = 900;
      scene.elements['element-0'].transform[4] = 100; bytes['asset-0'].fill(0);
      window.imageProbe.release(); const output = await pending, header = new DataView(output.buffer);
      const decoded = await createImageBitmap(new Blob([new Uint8Array(output)], { type: 'image/png' })), canvas = document.createElement('canvas');
      canvas.width = decoded.width; canvas.height = decoded.height; const context = canvas.getContext('2d')!; context.drawImage(decoded, 0, 0);
      const pixel = [...context.getImageData(1, 1, 1, 1).data]; decoded.close(); canvas.width = 0; canvas.height = 0;
      window.pageResources.releaseUnusedPageResources();
      return { width: header.getUint32(16), height: header.getUint32(20), pixel, usage: window.pageResources.resourceUsage() };
    });
    expect(result.width).toBe(320); expect(result.height).toBe(240); expect(result.pixel).toEqual([32, 64, 96, 255]); expect(result.usage).toEqual(emptyUsage);
  });

  it('reuses decoded sources for v3 page geometry and default-only edits', async () => {
    const result = await page.evaluate(async () => {
      const { scene, bytes } = window.makeResourceFixture(); if (scene.schemaVersion !== 3) throw new Error('Expected v3');
      const first = await window.pageResources.acquirePageResources(scene, bytes, 'page-1'), key = first.key; first.release();
      scene.pages['page-1'].size = { width: 900, height: 700 }; scene.pageSize = { width: 300, height: 300 };
      const second = await window.pageResources.acquirePageResources(scene, bytes, 'page-1'); const same = second.key === key; second.release();
      const calls = window.imageProbe.calls; window.pageResources.releaseUnusedPageResources(); return { same, calls, usage: window.pageResources.resourceUsage() };
    });
    expect(result.same).toBe(true); expect(result.calls).toBe(1); expect(result.usage).toEqual(emptyUsage);
  });

  it('reuses decoded pixels and identical adjustment sources across asset IDs and concurrent leases', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, fixture = window.makeResourceFixture(['#204060', '#204060'], true);
      const [first, second] = await Promise.all([api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'), api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1')]);
      const source = first.imageSources.get('element-0')!.source as HTMLCanvasElement;
      const same = first.images.get('asset-0') === first.images.get('asset-1') && first.images.get('asset-0') === second.images.get('asset-0')
        && source === first.imageSources.get('element-1')!.source && source === second.imageSources.get('element-0')!.source;
      const pixel = [...source.getContext('2d')!.getImageData(0, 0, 1, 1).data], held = api.resourceUsage();
      first.release(); first.release(); api.releaseUnusedPageResources(); const stillHeld = api.resourceUsage();
      second.release(); api.releaseUnusedPageResources();
      return { same, pixel, held, stillHeld, cleaned: api.resourceUsage(), decodes: window.imageProbe.calls, sourceCleared: [source.width, source.height] };
    });
    expect(result.same).toBe(true); expect(result.pixel).toEqual([58, 90, 122, 255]); expect(result.decodes).toBe(1);
    expect(result.held.retainedPixels).toBe(32); expect(result.held.pinnedEntries).toBe(2); expect(result.stillHeld.retainedPixels).toBe(32);
    expect(result.cleaned).toEqual(emptyUsage); expect(result.sourceCleared).toEqual([0, 0]);
  });

  it('does not snapshot or decode images behind a hidden ancestor', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, { scene, bytes } = window.makeResourceFixture();
      const image = scene.elements['element-0'];
      scene.elements.group = { ...image, type: 'group', childIds: ['element-0'], hidden: true };
      scene.pages['page-1'].childIds = ['group'];
      const lease = await api.acquirePageResources(scene, bytes, 'page-1'); const visible = [...lease.visibleElementIds]; lease.release(); api.releaseUnusedPageResources();
      return { visible, decodes: window.imageProbe.calls, usage: api.resourceUsage() };
    });
    expect(result).toEqual({ visible: [], decodes: 0, usage: emptyUsage });
  });

  it('caps concurrent real decodes at two and drains all queued pages', async () => {
    const pending = page.evaluate(async () => {
      const api = window.pageResources; window.imageProbe.blocked = true;
      const fixtures = ['#100000', '#002000', '#000030', '#404040'].map(color => window.makeResourceFixture([color]));
      const leases = await Promise.all(fixtures.map(fixture => api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1')));
      const maximum = window.imageProbe.maximum, calls = window.imageProbe.calls;
      leases.forEach(lease => lease.release()); api.releaseUnusedPageResources();
      return { maximum, calls, usage: api.resourceUsage() };
    });
    await page.waitForFunction(() => window.imageProbe.active === 2 && window.pageResources.resourceUsage().queuedDecodes === 2);
    expect(await page.evaluate(() => window.pageResources.resourceUsage().activeDecodes)).toBe(2);
    await page.evaluate(() => window.imageProbe.release());
    const result = await pending; expect(result.maximum).toBe(2); expect(result.calls).toBe(4); expect(result.usage).toEqual(emptyUsage);
  });

  it('preserves pinned images when full, rejects atomically, and succeeds after their lease is released', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, firstFixture = window.makeResourceFixture(['#100000']), secondFixture = window.makeResourceFixture(['#002000']);
      const releaseBudget = api.reserveImagePixels(api.RESOURCE_LIMITS.imagePixels - 16);
      const first = await api.acquirePageResources(firstFixture.scene, firstFixture.bytes, 'page-1'); let errorName = '';
      try { await api.acquirePageResources(secondFixture.scene, secondFixture.bytes, 'page-1'); } catch (error) { errorName = (error as Error).name; }
      const failedUsage = api.resourceUsage(), firstStillDecoded = first.images.get('asset-0')!.naturalWidth === 4;
      first.release(); const second = await api.acquirePageResources(secondFixture.scene, secondFixture.bytes, 'page-1');
      const secondReady = second.images.get('asset-0')!.naturalWidth === 4;
      second.release(); releaseBudget(); releaseBudget(); api.releaseUnusedPageResources();
      return { errorName, failedUsage, firstStillDecoded, secondReady, usage: api.resourceUsage() };
    });
    expect(result.errorName).toBe('ResourceBudgetError'); expect(result.firstStillDecoded).toBe(true); expect(result.secondReady).toBe(true);
    expect(result.failedUsage.retainedPixels).toBe(16); expect(result.failedUsage.pinnedEntries).toBe(1); expect(result.failedUsage.reservedPixels).toBe(64_000_000 - 16);
    expect(result.usage).toEqual(emptyUsage);
  });

  it('counts every source in one acquisition against the byte budget before returning a lease', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, retained = [];
      const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
        let value = index; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1; return value >>> 0;
      });
      const padded = (colors: string[], byteLength: number) => {
        const fixture = window.makeResourceFixture(colors);
        for (const [id, bytes] of Object.entries(fixture.bytes)) {
          // A valid private ancillary PNG chunk grows the byte footprint without growing decoded pixels.
          const extended = new Uint8Array(byteLength), view = new DataView(extended.buffer), offset = bytes.length - 12, length = byteLength - bytes.length - 12;
          extended.set(bytes.subarray(0, offset)); view.setUint32(offset, length); extended.set([112, 97, 68, 100], offset + 4);
          let crc = 0xFFFFFFFF; for (let index = offset + 4; index < offset + 8 + length; index++) crc = crcTable[(crc ^ extended[index]) & 255] ^ (crc >>> 8);
          view.setUint32(offset + 8 + length, (crc ^ 0xFFFFFFFF) >>> 0); extended.set(bytes.subarray(offset), byteLength - 12); fixture.bytes[id] = extended;
          fixture.scene.assets[id].byteLength = byteLength;
        }
        return fixture;
      };
      for (const color of ['#100000', '#002000', '#000030', '#404040']) {
        const fixture = padded([color], 5 * 1024 * 1024); retained.push(await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'));
      }
      const requested = padded(['#505050', '#606060'], 3 * 1024 * 1024);
      let errorName = '', unexpected: Awaited<ReturnType<typeof api.acquirePageResources>> | undefined;
      try { unexpected = await api.acquirePageResources(requested.scene, requested.bytes, 'page-1'); } catch (error) { errorName = (error as Error).name; }
      const afterAttempt = api.resourceUsage(); unexpected?.release(); retained.forEach(lease => lease.release()); api.releaseUnusedPageResources();
      return { errorName, afterAttempt, usage: api.resourceUsage() };
    });
    expect(result.errorName).toBe('ResourceBudgetError'); expect(result.afterAttempt.pinnedEntries).toBe(4);
    expect(result.afterAttempt.sourceBytes).toBeLessThanOrEqual(24 * 1024 * 1024); expect(result.usage).toEqual(emptyUsage);
  });

  it('releases failed decode reservations and retries the same source', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, fixture = window.makeResourceFixture(); window.imageProbe.failOnce = true;
      let failed = false; try { await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'); } catch (error) { failed = String(error).includes('Injected image decode failure'); }
      api.releaseUnusedPageResources(); const afterFailure = api.resourceUsage();
      const lease = await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'), decoded = lease.images.get('asset-0')!.naturalWidth;
      lease.release(); api.releaseUnusedPageResources();
      return { failed, afterFailure, decoded, calls: window.imageProbe.calls, usage: api.resourceUsage() };
    });
    expect(result.failed).toBe(true); expect(result.afterFailure).toEqual(emptyUsage); expect(result.decoded).toBe(4); expect(result.calls).toBe(2); expect(result.usage).toEqual(emptyUsage);
  });

  it('clears adjusted-image reservations on scratch-budget failure and reuses the original on retry', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, fixture = window.makeResourceFixture(undefined, true), releaseScratch = api.reserveScratchPixels(api.RESOURCE_LIMITS.scratchPixels);
      let errorName = ''; try { await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'); } catch (error) { errorName = (error as Error).name; }
      const failedUsage = api.resourceUsage(); releaseScratch();
      const lease = await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'), adjusted = lease.imageSources.get('element-0')!.source instanceof HTMLCanvasElement;
      lease.release(); api.releaseUnusedPageResources();
      return { errorName, failedUsage, adjusted, calls: window.imageProbe.calls, usage: api.resourceUsage() };
    });
    expect(result.errorName).toBe('ResourceBudgetError'); expect(result.failedUsage.reservedPixels).toBe(0); expect(result.failedUsage.pinnedEntries).toBe(0);
    expect(result.failedUsage.scratchPixels).toBe(16_000_000); expect(result.adjusted).toBe(true); expect(result.calls).toBe(1); expect(result.usage).toEqual(emptyUsage);
  });

  it('releases a cancelled sole caller and allows an immediate retry', async () => {
    const pending = page.evaluate(async () => {
      const api = window.pageResources, fixture = window.makeResourceFixture(), controller = new AbortController(); window.imageProbe.blocked = true;
      const lease = api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1', { signal: controller.signal });
      while (window.imageProbe.active === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      controller.abort(); window.imageProbe.release();
      let name = ''; try { await lease; } catch (error) { name = (error as Error).name; }
      const afterCancellation = api.resourceUsage();
      const retried = await api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1'); retried.release();
      while (window.imageProbe.active > 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      api.releaseUnusedPageResources();
      return { name, afterCancellation, calls: window.imageProbe.calls, usage: api.resourceUsage() };
    });
    const result = await pending; expect(result.name).toBe('AbortError'); expect(result.afterCancellation.pinnedEntries).toBe(0);
    expect(result.calls).toBe(2); expect(result.usage).toEqual(emptyUsage);
  });

  it('cancels one waiter without aborting another waiter for the same image', async () => {
    const result = await page.evaluate(async () => {
      const api = window.pageResources, fixture = window.makeResourceFixture(), controller = new AbortController(); window.imageProbe.blocked = true;
      const cancelled = api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1', { signal: controller.signal });
      const kept = api.acquirePageResources(fixture.scene, fixture.bytes, 'page-1');
      while (window.imageProbe.active === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      controller.abort(); let name = ''; try { await cancelled; } catch (error) { name = (error as Error).name; }
      const afterCancellation = api.resourceUsage(); window.imageProbe.release();
      const lease = await kept, width = lease.images.get('asset-0')!.naturalWidth; lease.release(); api.releaseUnusedPageResources();
      return { name, afterCancellation, width, calls: window.imageProbe.calls, usage: api.resourceUsage() };
    });
    expect(result.name).toBe('AbortError'); expect(result.afterCancellation.pinnedEntries).toBe(1);
    expect(result.width).toBe(4); expect(result.calls).toBe(1); expect(result.usage).toEqual(emptyUsage);
  });

  it('builds a shallow group and replaces visuals without replacing child groups or their handlers', async () => {
    const result = await page.evaluate(() => {
      const { scene } = window.makeResourceFixture([]), render = window.resourceRenderer, resources = new Map<string, HTMLImageElement>();
      scene.elements.child = { name: 'child', type: 'shape', kind: 'rect', width: 4, height: 4, transform: [1, 0, 0, 1, 0, 0], fill: '#ff0000', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0, opacity: 1, hidden: false, locked: false };
      scene.elements.group = { name: 'group', type: 'group', width: 10, height: 10, transform: [1, 0, 0, 1, 0, 0], opacity: 1, hidden: false, locked: false, childIds: ['child'] };
      const parent = render.makeElement(scene, 'group', resources, { children: false }), shallow = parent.find('.poster-element').length;
      const child = render.makeElement(scene, 'child', resources); let clicked = 0; child.on('click', () => clicked++); parent.add(child);
      scene.elements.group.width = 20; render.replaceElementVisuals(parent, scene, 'group', resources); child.fire('click');
      const kept = parent.findOne('#child') === child && child.getParent() === parent, hitArea = parent.getChildren()[0];
      const result = { shallow, kept, clicked, hitFirst: hitArea.hasName('hit-area'), hitWidth: hitArea.width(), children: parent.find('.poster-element').length };
      parent.destroy(); return result;
    });
    expect(result).toEqual({ shallow: 0, kept: true, clicked: 1, hitFirst: true, hitWidth: 20, children: 1 });
  });
});
