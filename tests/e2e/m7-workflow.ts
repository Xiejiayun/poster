import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, extname, join, relative } from 'node:path';
import type { ElementHandle, Frame, JSHandle, Locator, Page, FrameLocator } from 'playwright';
import { decodeSValue } from '@unidocs/svalue-codec';
import { exportNativePoster, importNativePoster, toDraftScene, type PosterSnapshot } from '@unidocs/doctype-poster';
import type { PosterRegistration } from '../../scripts/dev-local.ts';
import { inspectPdf, renderPdf } from '../pdf/runtime.ts';
import { vectorFixture } from './m5-print-export-e2e.ts';
import { assertM7VectorFixture, assertPhotoPdfSource, assertWorkflowPdfStatistics, M7_VECTOR_FIXTURE, M7_VECTOR_SAMPLES, type PhotoPdfSource, type WorkflowPdfEvidence } from '../../scripts/m7-pdf-evidence.ts';

export const M7_IFRAME = 'iframe[title="当前版本 · 文档视图"]';
export type M7Input = 'keyboard' | 'touch';
export async function verifyWorkflowPdf(page: Page, directory: string, pdf: { path: string; bytes: Buffer }, png: { path: string; bytes: Buffer }, size: { width: number; height: number }, options: { photoNative?: { path: string; bytes: Buffer }; vectorSamples?: boolean } = {}): Promise<WorkflowPdfEvidence> {
  const inspection = await inspectPdf(pdf.path); assert.equal(inspection.pages.length, 1);
  assert.deepEqual(inspection.pages[0].boxesPt.MediaBox, [0, 0, size.width * .75, size.height * .75]);
  const rendered = await renderPdf(pdf.path, { dpi: 96 }); assert.equal(rendered.length, 1);
  const pixels = await page.evaluate(async ({ actual, expected, points }) => {
    const decode = async (value: string) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))], { type: 'image/png' }));
      try { const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!; context.drawImage(bitmap, 0, 0);
        return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data }; }
      finally { bitmap.close(); }
    };
    const output = await decode(actual), source = await decode(expected);
    if (output.width !== source.width || output.height !== source.height) throw new Error('Independent PDF rendering and actual PNG have different dimensions');
    let delta = 0; const histogram = new Array<number>(256).fill(0), thirds = [0, 0, 0], counts = [0, 0, 0];
    for (let i = 0; i < output.rgba.length; i += 4) {
      const third = Math.min(2, Math.floor(Math.floor(i / 4 / output.width) * 3 / output.height));
      for (let channel = 0; channel < 3; channel++) { const difference = Math.abs(output.rgba[i + channel] - source.rgba[i + channel]); delta += difference; histogram[difference]++; thirds[third] += difference; counts[third]++; }
    }
    const quantile = (fraction: number) => { let sum = 0; const target = Math.ceil(output.width * output.height * 3 * fraction); for (let i = 0; i < histogram.length; i++) { sum += histogram[i]; if (sum >= target) return i; } throw new Error('Empty image difference histogram'); };
    return { width: output.width, height: output.height, meanRgbDelta: delta / (output.width * output.height * 3),
      channelAbsoluteDeltaQuantiles: { p50: quantile(.5), p90: quantile(.9), p95: quantile(.95), p99: quantile(.99), p100: quantile(1) },
      verticalThirdMeanRgbDelta: thirds.map((value, i) => value / counts[i]),
      samples: points.map(point => ({ ...point, rgba: [...output.rgba.slice((point.y * output.width + point.x) * 4, (point.y * output.width + point.x) * 4 + 4)] })) };
  }, { actual: Buffer.from(rendered[0].bytes).toString('base64'), expected: png.bytes.toString('base64'), points: options.vectorSamples ? M7_VECTOR_SAMPLES.map(({ label, x, y }) => ({ label, x, y })) : [] });
  assert.equal(pixels.width, size.width); assert.equal(pixels.height, size.height);
  const result: WorkflowPdfEvidence = { mode: options.photoNative ? 'natural-photo-diagnostic' : 'strict-whole-page', pdf: basename(pdf.path), png: basename(png.path), inspection: `${basename(pdf.path, extname(pdf.path))}.inspection.json`,
    rendering: relative(directory, rendered[0].path).replaceAll('\\', '/'), dpi: 96, ...pixels };
  if (options.photoNative) {
    const native = await importNativePoster(options.photoNative.bytes), images = Object.entries(native.scene.elements).filter(([, element]) => element.type === 'image');
    assert.equal(images.length, 1); const [elementId, element] = images[0]; assert(element.type === 'image');
    const asset = native.scene.assets[element.assetId], source = native.assets[element.assetId]; assert(asset && source);
    // Independent normalization of the *native source*, without product PDF
    // helpers. The default photo export contract is sRGB JPEG quality 0.9.
    const normalized = Buffer.from(await page.evaluate(async ({ base64, mimeType, width, height }) => {
      // The Host explicitly permits data: images but not blob: images. Use
      // those exact source bytes without changing or bypassing its policy.
      const image = new Image(); image.src = `data:${mimeType};base64,${base64}`; await image.decode();
      if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('Native photo dimensions differ from its actual bytes');
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { colorSpace: 'srgb' }); if (!context) throw new Error('Independent photo decoder has no Canvas');
      context.drawImage(image, 0, 0);
      const blob = await new Promise<Blob>((done, fail) => canvas.toBlob(value => value?.type === 'image/jpeg' ? done(value) : fail(new Error('Independent photo JPEG encoding failed')), 'image/jpeg', .9));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, { base64: Buffer.from(source).toString('base64'), mimeType: asset.mediaType, width: asset.width, height: asset.height }));
    const normalizedJpeg = `${basename(pdf.path, extname(pdf.path))}.native-normalized.jpg`; await writeFile(join(directory, normalizedJpeg), normalized);
    const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    result.photoSource = { native: basename(options.photoNative.path), elementId, assetId: element.assetId, sourceSha256: hash(source), normalizedJpeg,
      normalizedSha256: hash(normalized), encoder: 'HTMLImageElement / sRGB Canvas.toBlob', mimeType: 'image/jpeg', quality: .9 } satisfies PhotoPdfSource;
    await assertPhotoPdfSource(result, inspection, options.photoNative.bytes, normalized);
  } else assertWorkflowPdfStatistics(result, 'strict-whole-page');
  return result;
}
/** Read-only DOM observations; all identity/cache state lives in the test process. */
function forwardFocusCycles(page: Page) {
  type DocumentNodes = { id: number; nodes: ElementHandle<Element>[] };
  const documents = new Map<Frame, DocumentNodes>();
  const handles = new Set<JSHandle>();
  const seen = new Set<string>();
  let previous: string | null = null, nextDocument = 0, generation = 0, invalidated = false;
  const reset = () => { seen.clear(); previous = null; };
  const invalidate = () => { generation++; invalidated = true; documents.clear(); reset(); };
  const disposeHandles = async () => {
    const pending = [...handles]; handles.clear();
    const disposed = await Promise.allSettled(pending.map(handle => handle.dispose()));
    for (const result of disposed) if (result.status === 'rejected') throw result.reason;
  };
  // Event listeners invalidate immediately; release handles at a sequential read boundary
  // so an event callback does not dispose a handle while snapshot() is evaluating it.
  const flush = async () => {
    if (!invalidated) return;
    invalidated = false; documents.clear(); reset(); await disposeHandles();
  };
  page.on('framenavigated', invalidate); page.on('framedetached', invalidate);
  const snapshot = async (): Promise<string | null> => {
    await flush();
    if (invalidated) return null;
    const at = generation, chain: { node: ElementHandle<Element>; key: string }[] = [];
    const visited = new Set<Frame>();
    let frame = page.mainFrame();
    try {
      for (;;) {
        if (frame.isDetached() || visited.has(frame)) { invalidate(); return null; }
        visited.add(frame);
        const active = await frame.evaluateHandle(() => document.activeElement); handles.add(active);
        if (generation !== at) return null;
        const element = active.asElement();
        if (!element) return null;
        let documentNodes = documents.get(frame);
        if (!documentNodes) { documentNodes = { id: ++nextDocument, nodes: [] }; documents.set(frame, documentNodes); }
        // Compare all known nodes from this document in one RPC. No DOM/global marker,
        // text/selector identity, browser-specific branch, or per-old-chain RPC is needed.
        const observed = await element.evaluate((node, known) => ({
          index: known.indexOf(node), current: node.isConnected && node === document.activeElement,
          isFrame: /^(?:IFRAME|FRAME)$/.test(node.tagName), hasShadowFocus: !!node.shadowRoot?.activeElement,
        }), documentNodes.nodes);
        if (generation !== at || !observed.current || observed.hasShadowFocus) return null;
        const index = observed.index < 0 ? documentNodes.nodes.push(element) - 1 : observed.index;
        const node = documentNodes.nodes[index]; chain.push({ node, key: `${documentNodes.id}:${index}` });
        if (observed.index >= 0) { handles.delete(active); await active.dispose(); }
        if (generation !== at) return null;
        if (!observed.isFrame) break;
        const child = await node.contentFrame();
        if (generation !== at || !child) return null;
        frame = child;
      }
      // Recheck the whole path after descending; an unchanged iframe ancestor alone
      // never proves that the leaf stayed put or that a cycle was completed.
      const current = await Promise.allSettled(chain.map(({ node }) => node.evaluate(element =>
        element.isConnected && element === element.ownerDocument.activeElement && !element.shadowRoot?.activeElement)));
      const failures = current.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failures.length) throw (failures.find(({ reason }) =>
        !(reason instanceof Error && /Execution context was destroyed|Frame was detached/.test(reason.message))) ?? failures[0]).reason;
      return generation === at && current.every(result => result.status === 'fulfilled' && result.value) ? chain.map(item => item.key).join('/') : null;
    } catch (error) {
      if (error instanceof Error && /Execution context was destroyed|Frame was detached/.test(error.message)) {
        invalidate(); return null;
      }
      throw error;
    }
  };
  return {
    reset, flush,
    async repeated() {
      const key = await snapshot();
      if (key === null) { reset(); return false; }
      // Only a return after another complete chain is a cycle. Adjacent identical
      // chains keep the existing top-document stationary-boundary rule in charge.
      const repeated = key !== previous && seen.has(key);
      seen.add(key); previous = key; return repeated;
    },
    async dispose() {
      page.off('framenavigated', invalidate); page.off('framedetached', invalidate);
      documents.clear(); reset(); await disposeHandles();
    },
  };
}
/** All target discovery is read-only. Actions under keyboard acceptance use
 * actual Tab/arrow/activation events, never locator.focus/click. */
export async function tabTo(page: Page, target: Locator): Promise<void> {
  await target.waitFor({ state: 'visible', timeout: 90000 });
  let backwards = false;
  const cycles = forwardFocusCycles(page);
  try {
    for (let count = 0; count < 200; count++) {
      await cycles.flush();
      if (await target.evaluate(node => node === node.ownerDocument.activeElement)) return;
      const roving = await target.evaluate(node => {
        if (!node.hasAttribute('data-roving')) return null;
        const owner = node.closest('[aria-label="设计工具"], [aria-label="图层列表"], [aria-label="页面"]');
        const active = node.ownerDocument.activeElement;
        if (!owner || !active?.hasAttribute('data-roving') || !owner.contains(active)) return null;
        const buttons = [...owner.querySelectorAll('button[data-roving]:not(:disabled)')];
        return { from: buttons.indexOf(active), to: buttons.indexOf(node), vertical: owner.getAttribute('aria-label') === '图层列表' };
      });
      if (roving && roving.from >= 0 && roving.to >= 0) {
        cycles.reset();
        await page.keyboard.press(roving.vertical ? roving.from < roving.to ? 'ArrowDown' : 'ArrowUp' : roving.from < roving.to ? 'ArrowRight' : 'ArrowLeft');
        continue;
      }
      if (backwards) { await page.keyboard.press('Shift+Tab'); continue; }
      if (await cycles.repeated()) { backwards = true; await page.keyboard.press('Shift+Tab'); continue; }
      // Firefox can stop at the top document's last control instead of wrapping.
      // An unchanged iframe is not a boundary: focus can still move within it.
      const before = await page.evaluateHandle(() => {
        const active = document.activeElement;
        return active instanceof HTMLElement && active !== document.body && active !== document.documentElement && !/^(?:IFRAME|FRAME)$/.test(active.tagName) ? active : null;
      });
      try {
        await page.keyboard.press('Tab');
        if (before.asElement()) {
          try { backwards = await before.evaluate(node => !!node?.isConnected && node.ownerDocument === document && node === document.activeElement); }
          catch (error) {
            // Navigation invalidates the old focus handle; that is a change, not a boundary.
            if (!(error instanceof Error && /Execution context was destroyed/.test(error.message))) throw error;
          }
        }
      } finally { await before.dispose(); }
    }
    throw new Error(`Keyboard cannot reach ${await target.getAttribute('aria-label') ?? await target.textContent()} by Tab`);
  } finally { await cycles.dispose(); }
}
export async function activate(page: Page, target: Locator, input: M7Input): Promise<void> {
  if (input === 'touch') await target.tap();
  else { await tabTo(page, target); await page.keyboard.press('Enter'); }
}
export async function activateAndWaitFor<T>(page: Page, target: Locator, input: M7Input | 'mouse', wait: () => Promise<T>): Promise<T> {
  // Native traversal can outlast the event deadline. Arm only at the actual
  // activation boundary and observe both failures before either can reject.
  if (input === 'keyboard') await tabTo(page, target);
  const [event] = await Promise.all([wait(), Promise.resolve().then(() => input === 'keyboard'
    ? page.keyboard.press('Enter') : input === 'touch' ? target.tap() : target.click())]);
  return event;
}
export async function enterText(page: Page, target: Locator, value: string, input: M7Input): Promise<void> {
  if (input === 'touch') { await target.tap(); await target.fill(value); }
  else { await tabTo(page, target); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.insertText(value); }
}
export async function selectOption(page: Page, target: Locator, value: string, input: M7Input): Promise<void> {
  if (input === 'touch') { await target.selectOption(value); return; }
  await tabTo(page, target);
  // Home and ArrowDown traverse enabled options; a multi-type Host catalog
  // includes a disabled placeholder that must not add an extra key press.
  const index = await target.evaluate((node, value) => [...(node as unknown as HTMLSelectElement).options].filter(option => !option.matches(':disabled')).findIndex(option => option.value === value), value);
  assert(index >= 0); await page.keyboard.press('Home');
  for (let step = 0; step < index; step++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab'); assert.equal(await target.inputValue(), value);
}
export async function ready(view: FrameLocator, version?: number): Promise<void> {
  const root = view.locator(`[data-testid="poster-editor"]${version === undefined ? '' : `[data-version="${version}"]`}`);
  await root.waitFor({ timeout: 90000 }); await view.locator('canvas').first().waitFor({ state: 'attached', timeout: 90000 });
  // A short Host viewport deliberately gives the active panel the whole work
  // area. Resource readiness must still finish even while that canvas is hidden.
  await view.locator('.canvas-loading').waitFor({ state: 'detached', timeout: 90000 }); assert.equal(await view.locator('.canvas-error').count(), 0);
  if (!await view.locator('canvas').first().isVisible()) {
    assert.match(await root.getAttribute('class') ?? '', /\bcompact-layout\b/); assert.match(await root.getAttribute('class') ?? '', /\bpanel-primary\b/);
    await view.getByRole('button', { name: '返回画布', exact: true }).waitFor({ state: 'visible', timeout: 90000 });
    await root.locator('[data-editor-panel]:visible').first().waitFor({ state: 'visible', timeout: 90000 });
  }
}
export async function visibleDialog(view: FrameLocator, name: string): Promise<void> {
  const dialog = view.getByRole('dialog', { name, exact: true }); await dialog.waitFor();
  const bounds = await dialog.evaluate(element => {
    const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight };
  });
  assert(bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= bounds.vw + 1 && bounds.y + bounds.height <= bounds.vh + 1, `${name} must fit the actual frame viewport`);
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
}
export async function trapAndRestore(page: Page, view: FrameLocator, name: string, trigger: Locator, close: Locator): Promise<void> {
  const dialog = view.getByRole('dialog', { name, exact: true }); await visibleDialog(view, name);
  const contained = () => dialog.evaluate(element => element.contains(element.ownerDocument.activeElement));
  assert.equal(await contained(), true, 'Opening a modal must move focus inside');
  const count = await dialog.locator('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]').count();
  for (let i = 0; i < count + 2; i++) { await page.keyboard.press('Tab'); assert.equal(await contained(), true, 'Tab cannot leave the modal'); }
  for (let i = 0; i < count + 2; i++) { await page.keyboard.press('Shift+Tab'); assert.equal(await contained(), true, 'Shift+Tab cannot leave the modal'); }
  await activate(page, close, 'keyboard'); await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate(element => element === element.ownerDocument.activeElement), true, 'Closing a modal restores its trigger focus');
}
export async function createWorkflow(page: Page, registration: PosterRegistration, directory: string, input: M7Input, name: string) {
  await mkdir(directory, { recursive: true });
  const view = page.frameLocator(M7_IFRAME), portal = registration.urls.portal;
  await page.goto(`${portal}/portal/`);
  await activate(page, page.getByRole('button', { name: '新建文档', exact: true }), input);
  await enterText(page, page.getByLabel('名称', { exact: true }), name, input);
  // The Host type catalog loads asynchronously; native Tab must start after it enables this select.
  await page.locator('#create-document-type:enabled').waitFor({ state: 'visible', timeout: 90000 });
  await selectOption(page, page.getByLabel('文档类型', { exact: true }), registration.documentType, input);
  await activate(page, page.getByRole('button', { name: '创建', exact: true }), input);
  await page.waitForURL(/#\/d\//); const documentId = decodeURIComponent(page.url().split('#/d/')[1]!.split('/')[0]!);
  const url = `${portal}/portal/#/d/${documentId}`, api = `${portal}/api/v1/tenants/${registration.tenantId}/documents/${documentId}`;
  await ready(view, 0); assert.equal(await page.locator(M7_IFRAME).getAttribute('sandbox'), 'allow-scripts');
  assert.equal(await view.getByTestId('poster-editor').evaluate(() => window.origin), 'null');
  let version = 0, serial = 0;
  async function snapshot(at = version): Promise<PosterSnapshot> {
    const bytes = await page.evaluate(async url => { const response = await fetch(url, { cache: 'no-store' }); if (!response.ok) throw new Error(`M7 snapshot HTTP ${response.status}`); return [...new Uint8Array(await response.arrayBuffer())]; }, `${api}/versions/${at}/snapshot`);
    return decodeSValue(Uint8Array.from(bytes)) as unknown as PosterSnapshot;
  }
  async function save() {
    const changed = await view.getByTestId('poster-editor').getAttribute('data-dirty') === 'true';
    await activate(page, view.getByTestId('save-version'), input); if (changed) version++; await ready(view, version);
    await view.locator('[data-testid="save-version"]:enabled').waitFor({ timeout: 90000 });
    const current = await page.evaluate(async api => (await (await fetch(api, { cache: 'no-store' })).json() as { currentVersionIdx: number }).currentVersionIdx, api);
    assert.equal(current, version, 'Only the actual Host version counts as saved');
  }
  async function download(format: 'poster' | 'png' | 'pdf', name: string) {
    await selectOption(page, view.getByLabel('导出格式', { exact: true }), format, input);
    let trigger = view.getByTestId('export');
    if (format === 'pdf') {
      await activate(page, trigger, input);
      const dialog = view.getByRole('dialog', { name: 'PDF 导出预检', exact: true }); await visibleDialog(view, 'PDF 导出预检');
      trigger = dialog.getByRole('button', { name: '确认并下载全部 1 个 PDF', exact: true }); await trigger.waitFor({ timeout: 90000 });
    }
    const value = await activateAndWaitFor(page, trigger, input, () => page.waitForEvent('download', { timeout: 120000 }));
    const path = join(directory, `${++serial}-${name}.${format}`); await value.saveAs(path); assert.equal(await value.failure(), null);
    if (format === 'pdf') {
      const dialog = view.getByRole('dialog', { name: 'PDF 导出预检', exact: true }); await dialog.getByRole('status').filter({ hasText: 'PDF 导出完成' }).waitFor({ timeout: 90000 });
      assert.match(await dialog.getByRole('status').textContent() ?? '', /已完成 1\/1 个文件/); await activate(page, dialog.getByRole('button', { name: '关闭', exact: true }), input);
    }
    const bytes = await readFile(path); assert(bytes.length > 100); return { path, bytes };
  }
  async function selectLayer(id: string) {
    if (input === 'keyboard') {
      await activate(page, view.getByRole('button', { name: '进入图层', exact: true }), input);
      await enterText(page, view.getByLabel('搜索图层', { exact: true }), (await snapshot()).elements[id].name, input);
    } else await activate(page, view.getByRole('button', { name: '图层', exact: true }), input);
    await activate(page, view.getByTestId(`layer-${id}`), input);
    if (!await view.getByLabel('图层名称', { exact: true }).isVisible()) await activate(page, view.getByRole('button', { name: input === 'touch' ? '属性面板' : '进入属性', exact: true }), input);
  }
  async function native(name: string) { return importNativePoster((await download('poster', name)).bytes); }
  return { page, view, input, directory, documentId, url, api, snapshot, save, download, selectLayer, native, version: () => version };
}
export type Workflow = Awaited<ReturnType<typeof createWorkflow>>;

/** Additional actual Host document; it cannot replace the photo workflow. */
export async function verifyMobileVectorPdf(page: Page, registration: PosterRegistration, directory: string) {
  const target = await page.context().newPage();
  try {
    const flow = await createWorkflow(target, registration, directory, 'touch', 'M7 明确的 M5 矢量验收夹具');
    const input = join(directory, 'explicit-m5-vector-fixture.poster'), source = await exportNativePoster(vectorFixture(), {}); await writeFile(input, source);
    await activate(target, flow.view.getByRole('button', { name: '上传', exact: true }), 'touch');
    const chooser = await activateAndWaitFor(target, flow.view.getByRole('button', { name: '导入可编辑 .poster 文件', exact: true }), 'touch', () => target.waitForEvent('filechooser')); await chooser.setFiles(input);
    await flow.view.getByTestId('page-page-1').filter({ hasText: vectorFixture().pages['page-1'].name }).waitFor({ state: 'attached' });
    await ready(flow.view); await flow.save(); assert.deepEqual(toDraftScene(await flow.snapshot()), vectorFixture());
    await target.reload(); await ready(flow.view, 1);
    const native = await flow.download('poster', 'strict-vector-output'), png = await flow.download('png', 'strict-vector-output'), pdf = await flow.download('pdf', 'strict-vector-output');
    const evidence = { setupFixture: M7_VECTOR_FIXTURE, documentId: flow.documentId, formalVersion: flow.version(), input: basename(input), native: basename(native.path),
      pdfOutput: await verifyWorkflowPdf(target, directory, pdf, png, { width: 320, height: 240 }, { vectorSamples: true }) };
    await assertM7VectorFixture(evidence, await inspectPdf(pdf.path), source, native.bytes); return evidence;
  } finally { await target.close(); }
}
