// Promotion target: tests/core/m6-handoff-evidence-fixture.ts.
// Explicit synthetic report fixture. This is never browser/model-run evidence.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createSBlob, encodeSValue } from '@unidocs/svalue-codec';
import type { SValue } from '@unidocs/protocol';
import {
  agentCheckBasisDigest, applyLibraryTemplatePages, applyOperations, bindTemplatePhoto, builtinFontsForVersion,
  createTemplateIdFactory, exportNativePoster, instantiateTemplate, POSTER_AGENT_CHECK_POLICY, POSTER_AGENT_CHECK_SCOPE, POSTER_TEMPLATES, TEMPLATE_PHOTOS,
  verifyBuiltinPhoto, visiblePageElements, workingCopyIdentity, type LocalAssetBytes, type PhotoResource,
  type PosterDraftSceneV4,
} from '../../packages/doctype-poster/src/index.js';
import { TEXT_LAYOUT_POLICY } from '../../packages/doctype-poster/src/text-layout/index.js';
import { encodeDraft } from '../../packages/view-poster/src/draft-codec.js';
import { m6HandoffCaseIds, m6HandoffStages, type M6HandoffRegistration } from '../../scripts/m6-agent-handoff-summary.js';
import type { BrowserProvenance } from '../../scripts/provenance.js';
import runtime from '../../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import photos from '../../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import { richScene } from './v4-test-support.js';

type Row = Record<string, any>;
type Ref = { path: string; byteLength: number; sha256: string };
type Put = (path: string, value: Uint8Array | string) => Promise<void>;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Independent fixture encoder for the published UniCAS v1 wire contract. Do not
// derive expected SBlob identities from the report verifier's implementation.
export function fixtureCasHash(bytes: Uint8Array, contentType: string, refs: readonly string[] = []): string {
  const type = Buffer.from(contentType), header = Buffer.alloc(24);
  header.write('UD'); header.writeUInt16LE(1, 2); header.writeBigUInt64LE(BigInt(bytes.length), 8);
  header.writeUInt32LE(refs.length, 16); header.writeUInt16LE(type.length, 20);
  return sha(Buffer.concat([header, type, ...refs.map(ref => Buffer.from(ref, 'hex')), bytes]));
}
const MODEL = 'poster-m6-explicit-model-fixture', engineVersion = `${TEXT_LAYOUT_POLICY};modules/${runtime.identity}`;
const copy = <T>(value: T): T => structuredClone(value);
export async function makeM6HandoffEvidenceFixture(put: Put, provenance: BrowserProvenance) {
  const registration: M6HandoffRegistration = { documentType: 'explicit-test-poster', contractIdx: 0,
    artifactHashes: { view: '1'.repeat(64), card: '2'.repeat(64), worker: '3'.repeat(64), initialSnapshot: '4'.repeat(64) },
    modelConfigured: false, modelMode: 'local-test-fixture', localModelFixture: { provider: 'anthropic', model: MODEL } };
  const objects = new Map<string, { ref: Ref; value: any }>(), operators: Row[] = [];
  type StagedFile = { bytes: Buffer; sha256: string };
  const staged = new Map<string, StagedFile>(), published = new Map<string, StagedFile>();
  function stage(path: string, value: Uint8Array): Ref {
    const bytes = Buffer.from(value), previous = staged.get(path);
    const file = previous?.bytes.equals(bytes) ? previous : { bytes, sha256: sha(bytes) };
    staged.set(path, file); return { path, byteLength: file.bytes.length, sha256: file.sha256 };
  }
  async function binary(path: string, bytes: Uint8Array): Promise<Ref> {
    return stage(path, bytes);
  }
  async function object(path: string, value: any): Promise<Ref> {
    const ref = await binary(path, Buffer.from(JSON.stringify(value))); objects.set(path, { ref, value }); return ref;
  }
  async function flush() {
    const changed = [...staged].filter(([path, file]) => !published.get(path)?.bytes.equals(file.bytes));
    for (let offset = 0; offset < changed.length; offset += 8) {
      await Promise.all(changed.slice(offset, offset + 8).map(async ([path, file]) => {
        await put(path, file.bytes); published.set(path, file);
      }));
    }
  }
  const runtimeIdentity = await object('m6-agent-handoff/runtime-identity.json', { engineVersion, runtimeManifest: runtime,
    builtinFontHashes: Object.fromEntries(Object.entries(builtinFontsForVersion(4)).map(([id, font]) => [id, font.digest])) });
  const evidence: Row = { schemaVersion: 1, status: 'passed', caseIds: [...m6HandoffCaseIds], checkNames: [...m6HandoffStages],
    documentType: registration.documentType, contractIdx: 0, artifactHashes: copy(registration.artifactHashes),
    browser: copy(provenance.browser), provenance: copy(provenance), fixture: { kind: 'explicit-local-model-fixture', model: MODEL, externalModelValidated: false, modelMode: 'local-test-fixture', modelConfigured: false }, runtimeIdentity, cases: [], diagnostics: [] };
  const photoInfo = photos.find(item => item.id === 'atelier-still-life')!;
  const photoBytes = new Uint8Array(await readFile(new URL(`../../packages/view-poster/assets/photos/${photoInfo.file}`, import.meta.url)));
  const photo = verifyBuiltinPhoto(photoInfo as PhotoResource, photoBytes);
  function scene(title: string): PosterDraftSceneV4 {
    const value = applyOperations(richScene('Original text'), [{ type: 'addPage', pageId: 'target', size: { width: 900, height: 900 } }]);
    value.pages.target.name = title; return value;
  }
  function read(scene: PosterDraftSceneV4, assets: LocalAssetBytes, version: number) {
    const identity = workingCopyIdentity(scene, assets);
    return { version, data: { document: scene, identity, workingCopyDigest: identity.digest, pageCount: scene.pageOrder.length,
      pageDirectory: scene.pageOrder.map((pageId, i) => ({ pageId, pageNumber: i + 1, size: scene.pages[pageId].size })),
      source: { kind: 'agent_working_copy', base: 'latest_formal_snapshot_at_round_start', includesCurrentRoundEdits: true, includesBrowserDrafts: false } } };
  }
  function check(readResult: ReturnType<typeof read>) {
    const text = visiblePageElements(readResult.data.document).filter(item => item.element.type === 'text'), requested = new Set<string>();
    for (const { element } of text) if (element.type === 'text' && 'defaultStyle' in element) { requested.add(element.defaultStyle.fontId); element.runs.forEach(run => requested.add(run.style.fontId)); }
    const fontDigests = [...requested].sort().map(fontId => {
      const axes: Record<string, number> = {};
      if (fontId === 'noto-serif-regular' || fontId === 'noto-serif-bold') axes.wght = builtinFontsForVersion(4)[fontId].weight;
      return { fontId, sha256: builtinFontsForVersion(4)[fontId].digest, axes };
    });
    const basis = { workingCopyDigest: readResult.data.workingCopyDigest, capability: 'structure+deterministic-text-layout', complete: true, engineVersion, fontDigests };
    return { version: readResult.version, data: { source: 'agent_working_copy', ...basis, identity: readResult.data.identity, checkPolicy: POSTER_AGENT_CHECK_POLICY, scope: POSTER_AGENT_CHECK_SCOPE,
      checkBasisDigest: agentCheckBasisDigest(basis), findings: [], layoutInputs: text.map(item => ({ pageId: item.pageId, elementId: item.id, inputDigest: 'a'.repeat(64) })) } };
  }
  for (const [index, caseId] of m6HandoffCaseIds.entries()) {
    const template = caseId.startsWith('template-'), positive = index < 2 || template;
    const baselineAt = index === 4 || template ? 1 : 0, formalAt = index === 1 ? 2 : 1;
    const finalAt = positive ? template ? 2 : formalAt : index === 4 ? 2 : index === 5 ? 1 : 0;
    const documentId = `report-fixture-${index}`, threadId = `thread-fixture-${index}`, base = scene('Formal base'), draft = scene(`Draft ${caseId}`), a = scene('Earlier in-flight A');
    let after = draft, afterAssets: LocalAssetBytes = {};
    const mode = caseId.slice('template-'.length), idPrefix = `report-${index}`;
    const operation = { templateId: 'atelier-editorial-set', templateVersion: '1', targetPageId: 'target', idPrefix,
      application: { mode, ...(mode === 'replace-page' ? { pageIndex: 2, sizePolicy: 'fit-current' } : {}) } };
    if (template) {
      const prepared = bindTemplatePhoto(instantiateTemplate(operation.templateId, { targetVersion: 4, idFactory: createTemplateIdFactory(idPrefix) }), TEMPLATE_PHOTOS[operation.templateId], photo);
      const applied = applyLibraryTemplatePages(draft, 'target', prepared.scene, prepared.assets, {}, operation.application as Parameters<typeof applyLibraryTemplatePages>[5], undefined, idPrefix);
      after = applied.scene as PosterDraftSceneV4; afterAssets = applied.bytes;
    }
    const finalScene = template ? after : index === 4 ? scene('Rival formal content') : index === 5 || positive ? draft : base;
    const versions = Array.from({ length: finalAt + 1 }, (_, versionIdx) => ({ versionIdx, parentVersionIdx: versionIdx ? versionIdx - 1 : null,
      documentContractIdx: 0, authorAgentId: template && versionIdx === 2 ? 'agent-test' : 'human-test', submissionId: template && versionIdx === 2 ? `submission-${index}` : `human-${index}-${versionIdx}`,
      addressedComments: template && versionIdx === 2 ? [{ threadId, commentIdx: 0, baseVersionIdx: baselineAt }] : [], createdAt: '2026-10-29T00:00:00Z' }));
    const originalThread = { threadId, comments: [{ commentIdx: 0, baseVersionIdx: baselineAt, content: { text: 'Explicit report fixture' }, location: null }], replies: [] as Row[] };
    const replyText = `Explicit synthetic report fixture ${caseId}`;
    const finalThread = copy(originalThread); if (positive) finalThread.replies.push({ replyIdx: 0, respondThroughCommentIdx: 0, content: { text: replyText }, authorAgentId: 'agent-test', submissionId: `submission-${index}` });
    async function point(name: string, at: number, thread: Row) {
      const document = { documentId, documentType: registration.documentType, currentVersionIdx: at, runningSince: null,
        lastRun: name === 'final' && positive ? { runId: `run-${index}`, outcome: 'succeeded' } : null };
      const list = copy(versions.filter(item => item.versionIdx <= at));
      return { document, versions: list, thread, raw: { document: await object(`${prefix}${name}-document.json`, document),
        versions: await object(`${prefix}${name}-versions.json`, list), thread: await object(`${prefix}${name}-thread.json`, thread) } };
    }
    const prefix = `m6-agent-handoff/${caseId}/`, humanIndices = positive ? index === 1 ? [1, 2] : [1] : index === 4 ? [1, 2] : index === 5 ? [1] : [];
    const row: Row = { caseId, name: m6HandoffStages[index], documentId, threadId, targetPageId: 'target',
      baseline: await point('baseline', baselineAt, originalThread), final: await point('final', finalAt, finalThread),
      traffic: { agentRuns: positive ? [{ sequence: 10, method: 'POST', endpoint: 'agent-runs', status: 202, response: { runId: `run-${index}`, delivery: 'accepted' } }] : [],
        versionPosts: humanIndices.map(at => ({ sequence: at, method: 'POST', endpoint: 'versions', status: 201, observedCurrentVersionIdx: at - 1, response: { versionIdx: at } })) },
      snapshots: [], nativeFiles: [], drafts: [], resources: [], detail: positive ? { formalVersionIdx: formalAt, freshNativePurpose: 'after',
        settled: { kind: 'operator-succeeded', runId: `run-${index}` }, modelCallsBefore: 0 } : { settled: { kind: 'preparation-rejected', message: 'Explicit synthetic rejection fixture' },
        modelCallsBefore: 0, modelCallsAfter: 0, formalBefore: baselineAt, formalAfter: finalAt, preservedDraftPurposes: ['before', 'after-rejection'] } };
    const scenes = new Map<number, [PosterDraftSceneV4, LocalAssetBytes]>();
    scenes.set(baselineAt, [template ? draft : base, {}]);
    if (index === 1) scenes.set(1, [a, {}]);
    scenes.set(finalAt, [finalScene, template ? afterAssets : {}]);
    for (const [versionIdx, [value, assets]] of scenes) {
      const snapshot = { ...value, assets: Object.fromEntries(Object.entries(value.assets).map(([id, metadata]) => [id, { ...metadata, blob: createSBlob(fixtureCasHash(assets[id], metadata.mediaType)) }])) };
      row.snapshots.push({ versionIdx, file: await binary(`${prefix}v${versionIdx}.cbor`, encodeSValue(snapshot as unknown as SValue)) });
      for (const [assetId, bytes] of Object.entries(assets)) row.resources.push({ purpose: `v${versionIdx}`, assetId, kind: 'image', blobHash: fixtureCasHash(bytes, value.assets[assetId].mediaType),
        file: await binary(`${prefix}v${versionIdx}-${assetId}.bin`, bytes), mediaType: value.assets[assetId].mediaType, catalogPhotoId: photoInfo.id });
    }
    async function native(purpose: string, value: PosterDraftSceneV4, assets: LocalAssetBytes = {}) {
      row.nativeFiles.push({ purpose, file: await binary(`${prefix}${purpose}.poster`, await exportNativePoster(value, assets)), workingCopyDigest: workingCopyIdentity(value, assets).digest });
    }
    async function durable(purpose: string, value: PosterDraftSceneV4, baseVersionIdx: number, retained?: Uint8Array) {
      const state = { version: 4 as const, scene: value, savedScene: base, undo: [], redo: [], dirty: true };
      const bytes = retained ?? encodeDraft(state, {});
      row.drafts.push({ purpose, file: await binary(`${prefix}${purpose}.draft`, bytes), baseVersionIdx, format: 'unidocs.poster.draft/v4', state: { dirty: true }, updatedAt: '2026-10-29T00:00:00Z' });
      return bytes;
    }
    if (!positive) {
      const retained = await durable('before', draft, baselineAt);
      // The aborted transaction reads the same durable record, including ZIP metadata.
      await durable('after-rejection', draft, finalAt, index === 3 ? retained : undefined);
      if (index === 2) { const input = { elementId: 'text', valueBefore: 'Original text', valueAfterRejection: 'Pending composition', valueAfterCompositionEnd: 'Pending composition', syntheticCompositionEvents: true, physicalImeValidated: false }; row.detail.input = { ...input, artifact: await object(`${prefix}input.json`, input) }; }
      if (index === 3) row.detail.fault = { kind: 'indexeddb-transaction-abort', armed: false, count: 1 };
      if (index === 4) row.detail.rivalCommittedVersionIdx = 2;
      if (index === 5) {
        await native('before', draft); await native('after', draft);
        Object.assign(row.detail, { connection: { oldFrameDetached: true, newFrameLoaded: true, heldDocumentResponses: 2,
          pendingRefresh: await object(`${prefix}connection-refresh-pending.json`, { fault: { holdSnapshot: true, snapshotHolds: 1 }, notice: '正在刷新文档版本…', busy: 'true', iframeCount: 0 }) }, beforeNativePurpose: 'before', freshNativePurpose: 'after' });
      }
    } else {
      await native('after', finalScene, template ? afterAssets : {});
      if (index === 1) {
        await native('save-a', a); await native('post-handoff-draft', scene('New local draft after Agent')); await durable('inflight-b', draft, 0);
        Object.assign(row.detail, { firstSavedNativePurpose: 'save-a', beforeDraftPurpose: 'inflight-b', postHandoffNativePurpose: 'post-handoff-draft',
          gate: await object(`${prefix}inflight-gate.json`, { agentRequests: 0, modelCalls: 0, formalVersionIdx: 1, latestDraftPurpose: 'inflight-b', fault: { commitHolds: 1 } }) });
      } else { await native('before', draft); row.detail.beforeNativePurpose = 'before'; }
      const beforeRead = read(draft, {}, 0), beforeCheck = check(beforeRead), afterRead = read(after, afterAssets, 1), afterCheck = check(afterRead);
      const querySchema = { type: 'object', additionalProperties: false, properties: {} };
      const calls: Row[] = [{ name: 'read_document', input: {}, result: beforeRead }, { name: 'get_templates', input: {}, result: { version: 0, data: POSTER_TEMPLATES.map(item => ({ ...item, pageCount: 'pageCount' in item ? item.pageCount : 1 })) } }, { name: 'check_document', input: {}, result: beforeCheck }];
      if (template) calls.push({ name: 'apply_template_pages', input: operation, result: { version: 1, success: true } }, { name: 'read_document', input: {}, result: afterRead }, { name: 'check_document', input: {}, result: afterCheck }, { name: 'check_document', input: {}, result: copy(afterCheck) });
      else calls.push({ name: 'check_document', input: {}, result: copy(beforeCheck) });
      calls.push({ name: 'reply', input: { threadId, text: replyText }, result: { recorded: true, threadId } });
      calls.forEach((call, n) => { call.toolCallId = `synthetic-tool-${index}-${n}`; if (typeof call.result.version === 'number') call.workingCopyVersion = call.result.version; });
      const operator = { kind: 'explicit-local-model-fixture', documentId, threadId, formalVersionIdx: formalAt, model: MODEL, completed: true, modelCalls: calls.length + 1, errors: [], replyText,
        toolSchemas: { read_document: copy(querySchema), get_templates: copy(querySchema), check_document: copy(querySchema), reply: { properties: { threadId: { enum: [threadId] } } },
          apply_template_pages: { required: ['templateId', 'templateVersion', 'targetPageId', 'application', 'idPrefix'] } }, calls,
        reads: calls.filter(item => item.name === 'read_document').map(item => item.result), checks: calls.filter(item => item.name === 'check_document').map(item => item.result) };
      operators.push(operator); row.operator = await object(`${prefix}operator.json`, operator); row.detail.modelCallsAfter = operator.modelCalls;
      if (template) Object.assign(row.detail, { mode, idPrefix, beforeVersionIdx: 1, afterVersionIdx: 2, beforeNativePurpose: 'before', afterNativePurpose: 'after' });
    }
    evidence.cases.push(row);
  }
  async function write() {
    for (const { ref, value } of objects.values()) Object.assign(ref, stage(ref.path, Buffer.from(JSON.stringify(value))));
    stage('m6-agent-handoff/evidence.json', Buffer.from(JSON.stringify(evidence)));
    await flush();
  }
  await write();
  return { evidence, registration, operators, stages: [...m6HandoffStages], objects, write,
    async rebind(ref: Ref, bytes: Uint8Array) { Object.assign(ref, stage(ref.path, bytes)); await flush(); } };
}
