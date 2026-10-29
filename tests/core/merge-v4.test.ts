import { describe, expect, it } from 'vitest';
import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { planV4Merge, resolveV4Merge, type MergeChoice, type V4MergeInput } from '../../packages/doctype-poster/src/merge-v4.js';
import { richScene } from './v4-test-support.js';
import { candidate, chosen, copy, input, merged, resolve, scene } from './merge-v4-test-support.js';

describe('v4 pure three-way merge', () => {
  it.each([[1, 1, 1, 1], [1, 1, 0.4, 0.4], [1, 0.4, 1, 0.4], [1, 0.4, 0.4, 0.4]])('uses the exact three-way truth table %j/%j/%j', (b, l, r, expected) => {
    const data = input(); data.base.scene.elements.a!.opacity = b; data.local.scene.elements.a!.opacity = l; data.remote.scene.elements.a!.opacity = r;
    const before = copy(data); expect(merged(data).scene.elements.a!.opacity).toBe(expected); expect(data).toEqual(before);
  });
  it('merges independent elements and fields, with a precise remote delta', () => {
    const data = input(scene(['a', 'b'])); data.local.scene.elements.a!.name = 'local'; data.remote.scene.elements.a!.opacity = 0.5; data.local.scene.elements.b!.hidden = true;
    const result = merged(data); expect(result.scene.elements.a).toMatchObject({ name: 'local', opacity: 0.5 });
    expect(result.scene.elements.b!.hidden).toBe(true); expect(result.deltaFromRemote.map(change => change.target)).toEqual(['elements.a', 'elements.b']);
  });
  it('does not equate missing, null, false or visually equivalent colors', () => {
    const data = input(); data.local.scene.elements.a!.shadow = null; data.remote.scene.elements.a!.shadow = { color: '#000000', blur: 1, offsetX: 0, offsetY: 0 };
    const plan = planV4Merge(data), conflict = plan.conflicts.find(row => row.fields.includes('shadow'))!;
    expect(conflict.candidates.base).toEqual({ present: true, value: {} }); expect(conflict.candidates.local).toEqual({ present: true, value: { shadow: null } });
    expect(resolve(plan).status).toBe('unresolved'); expect(candidate(resolve(plan, chosen(plan, 'base'))).scene.elements.a).not.toHaveProperty('shadow');
    const colors = input(); (colors.local.scene.elements.a as ReturnType<typeof scene>['elements'][string] & { fill: string }).fill = '#AABBCC';
    (colors.remote.scene.elements.a as typeof colors.local.scene.elements.a & { fill: string }).fill = '#aabbcc';
    expect(planV4Merge(colors).conflicts.some(row => row.fields.includes('fill'))).toBe(true);
  });
  it('owns and freezes plans and candidates without input aliases', () => {
    const data = input(); const plan = planV4Merge(data); data.local.scene.elements.a!.name = 'later';
    const result = candidate(resolve(plan)); expect(result.scene.elements.a!.name).toBe('a'); expect(Object.isFrozen(plan.sources.local.elements.a)).toBe(true);
    expect(() => { plan.sources.local.elements.a!.name = 'tamper'; }).toThrow(); expect(Object.isFrozen(result.scene.elements.a!.transform)).toBe(true);
    expect(resolve(copy(plan)).status).toBe('blocked');
  });
  it('has deterministic identities independent of object key insertion order', () => {
    const data = input(); data.local.scene.elements.a!.name = 'L'; data.remote.scene.elements.a!.name = 'R';
    const reordered = copy(data); reordered.remote.scene.elements.a = Object.fromEntries(Object.entries(reordered.remote.scene.elements.a!).reverse()) as typeof reordered.remote.scene.elements.a;
    const a = planV4Merge(data), b = planV4Merge(reordered); expect(a.planDigest).toBe(b.planDigest); expect(a.conflicts).toEqual(b.conflicts);
    expect(candidate(resolve(a, chosen(a, 'local'))).candidateDigest).toBe(candidate(resolve(b, chosen(b, 'local'))).candidateDigest);
  });
  it('keeps rich text and grapheme runs atomic', () => {
    const data = input(richScene('中👩‍👩‍👦é')); const l = data.local.scene.elements.text!, r = data.remote.scene.elements.text!;
    if (l.type !== 'text' || r.type !== 'text') throw new Error('fixture');
    l.text = '本地'; l.runs[0]!.end = 2; r.defaultStyle.fill = '#cc0000'; r.runs[0]!.style.fill = '#cc0000';
    const plan = planV4Merge(data); expect(plan.conflicts.map(row => row.kind)).toEqual(['text-content']);
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements.text).toEqual(l);
    expect(candidate(resolve(plan, chosen(plan, 'remote'))).scene.elements.text).toEqual(r);
  });
  it('rejects invalid rich text, schema and accessor inputs before planning', () => {
    const data = input(richScene('😀')); const text = data.local.scene.elements.text!; if (text.type !== 'text') throw new Error('fixture'); text.runs[0]!.end = 1;
    expect(() => planV4Merge(data)).toThrow();
    const invalid = input(); (invalid.local.scene as unknown as { schemaVersion: number }).schemaVersion = 3; expect(() => planV4Merge(invalid)).toThrow();
    const getter = input(); let reads = 0; Object.defineProperty(getter.local.scene, 'pageSize', { enumerable: true, get() { reads++; return {}; } });
    expect(() => planV4Merge(getter)).toThrow(); expect(reads).toBe(0);
  });
  it('merges the document default and page dimensions as separate atomic pairs', () => {
    const data = input(); data.local.scene.pageSize = { width: 800, height: 600 }; data.remote.scene.pages['page-1']!.size = { width: 900, height: 700 };
    const result = merged(data); expect(result.scene.pageSize).toEqual({ width: 800, height: 600 }); expect(result.scene.pages['page-1']!.size).toEqual({ width: 900, height: 700 });
    data.local.scene.pages['page-1']!.size.width = 1200; expect(planV4Merge(data).conflicts.some(row => row.fields.includes('size'))).toBe(true);
  });
  it('keeps hard gradient stops and all geometry values intact', () => {
    const data = input(); const gradient = { kind: 'linear' as const, from: [0, 0] as [number, number], to: [1, 1] as [number, number], stops: [{ offset: 0, color: '#000000' }, { offset: 0.5, color: '#ffffff' }, { offset: 0.5, color: '#ff0000' }, { offset: 1, color: '#000000' }] };
    const element = data.local.scene.elements.a!; if (element.type !== 'shape') throw new Error('fixture'); element.fill = gradient; data.remote.scene.elements.a!.transform[4] = 50;
    expect(merged(data).scene.elements.a).toMatchObject({ fill: gradient, transform: [1, 0, 0, 1, 50, 0] });
  });
  it('requires explicit review of a new local lock and preserves remote locks', () => {
    const data = input(); data.local.scene.elements.a!.locked = true;
    const plan = planV4Merge(data); expect(plan.conflicts[0]!.kind).toBe('lock-policy');
    expect(candidate(resolve(plan, chosen(plan, 'local'))).scene.elements.a!.locked).toBe(true);
    data.remote.scene.elements.a!.locked = true; data.local.scene.elements.a!.locked = false;
    expect(merged(data).scene.elements.a!.locked).toBe(true);
  });
  it.each(['documentId', 'documentType', 'contractId', 'connectionEpoch', 'sourceRecoveryId', 'sourceRecoveryDigest', 'baseVersionIdx', 'remoteVersionIdx', 'localRevision'] as const)('binds %s into the basis digest', field => {
    const data = input(), original = planV4Merge(data);
    if (typeof data.basis[field] === 'number') (data.basis as unknown as Record<string, unknown>)[field] = (data.basis[field] as number) + 1;
    else (data.basis as unknown as Record<string, unknown>)[field] = field === 'sourceRecoveryDigest' ? `sha256:${'b'.repeat(64)}` : `${data.basis[field]}-changed`;
    expect(planV4Merge(data).basisDigest).not.toBe(original.basisDigest);
  });
  it('rejects stale revision/digests, unknown and forbidden choices', () => {
    const data = input(); data.local.scene.elements.a!.name = 'L'; data.remote.scene.elements.a!.name = 'R'; const plan = planV4Merge(data);
    const choices = { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision: 1, choices: chosen(plan, 'local') };
    expect(resolveV4Merge(plan, choices, { basisDigest: plan.basisDigest, choiceRevision: 2 }).status).toBe('blocked');
    expect(resolveV4Merge(plan, { ...choices, planDigest: 'a'.repeat(64) }, { basisDigest: plan.basisDigest, choiceRevision: 1 }).status).toBe('blocked');
    expect(resolve(plan, { [`m6-${'f'.repeat(64)}`]: 'local' }).status).toBe('blocked');
    expect(resolve(plan, { [plan.conflicts[0]!.id]: 'keep-both' }).status).toBe('blocked');
    expect(candidate(resolve(plan, chosen(plan, 'local'), 2)).candidateDigest).not.toBe(candidate(resolve(plan, chosen(plan, 'local'), 1)).candidateDigest);
  });
  it('does not require the remote version number to be greater', () => {
    const data = input(); data.basis.baseVersionIdx = 10; data.basis.remoteVersionIdx = 2; expect(merged(data).scene).toEqual(data.base.scene);
  });
  it('returns the same plan and resolution in an actual Node Worker', async () => {
    const data = input(); data.local.scene.elements.a!.name = 'local';
    const plan = planV4Merge(data), expected = { plan, result: resolve(plan) };
    const worker = new Worker(`(async () => { const { parentPort, workerData } = require('node:worker_threads'); await import(workerData.loader); const { planV4Merge, resolveV4Merge } = await import(workerData.module); const plan = planV4Merge(workerData.input); const result = resolveV4Merge(plan, { planDigest: plan.planDigest, basisDigest: plan.basisDigest, revision: 0, choices: {} }, { basisDigest: plan.basisDigest, choiceRevision: 0 }); parentPort.postMessage({ plan, result }); })().catch(error => { throw error; });`, {
      eval: true, execArgv: [], workerData: { loader: new URL('../../scripts/source-loader.mjs', import.meta.url).href, module: new URL('../../packages/doctype-poster/src/merge-v4.ts', import.meta.url).href, input: data },
    });
    try { const actual = await new Promise((accept, reject) => { worker.once('message', accept); worker.once('error', reject); }); expect(actual).toEqual(expected); }
    finally { await worker.terminate(); }
  });
  it('keeps the production dependency graph free of View, DOM, Host and layout runtimes', async () => {
    const seen = new Set<string>();
    async function visit(url: URL): Promise<void> {
      if (seen.has(url.href)) return; seen.add(url.href);
      const source = await readFile(fileURLToPath(url), 'utf8');
      expect(source).not.toMatch(/(?:from\s*|import\s*\()['"](?:konva|react|fontkit|@unidocs\/(?:view-client|agent-runtime))|\b(?:document|window)\.|\bnew\s+FontFace\b/);
      for (const match of source.matchAll(/(?:from\s*|import\s*\()['"]([^'"]+)['"]/g)) if (match[1]!.startsWith('.')) {
        const dependency = new URL(match[1]!.replace(/\.js$/, '.ts'), url);
        expect(dependency.pathname).not.toMatch(/view-poster|poster-operator|text-layout\/(?:index|engine|runtime)/); await visit(dependency);
      }
    }
    await visit(new URL('../../packages/doctype-poster/src/merge-v4.ts', import.meta.url));
  });
});
