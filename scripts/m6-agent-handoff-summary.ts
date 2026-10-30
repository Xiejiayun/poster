import { expectedHostCspConsole, expectedHttpConsole } from '../tests/e2e/browser-profiles.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { computeNodeDigest, encodeHeader, hashToHex } from '@unicas/codec';
import { decodeSValue, isSBlob } from '@unidocs/svalue-codec';
import {
  agentCheckBasisDigest, assertPosterSnapshot, builtinFontsForVersion, effectivePageSize, importNativePoster, instantiateTemplate,
  POSTER_AGENT_CHECK_POLICY, POSTER_AGENT_CHECK_SCOPE, POSTER_LIMITS_V4, POSTER_TEMPLATES, TEMPLATE_PHOTOS, toDraftScene, visiblePageElements, workingCopyIdentity,
  type LocalAssetBytes, type PosterDraftSceneV4, type PosterSnapshotV4,
} from '@unidocs/doctype-poster';
import { TEXT_LAYOUT_POLICY } from '../packages/doctype-poster/src/text-layout/index.js';
import { decodeDraft } from '../packages/view-poster/src/draft-codec.js';
import runtime from '../packages/doctype-poster/assets/text-runtime/manifest.json' with { type: 'json' };
import photos from '../packages/view-poster/assets/photos/manifest.json' with { type: 'json' };
import type { BrowserProvenance } from './provenance.js';

type Row = Record<string, any>;
type ReadBound = (path: string) => Promise<Buffer>;
export interface M6HandoffRegistration {
  documentType: string; contractIdx: number; artifactHashes: Record<string, string>;
  modelConfigured: boolean; modelMode?: string; localModelFixture?: { provider: string; model: string };
  urls?: { portal: string };
}
// Deliberately independent of executable browser modules.
export const m6HandoffCaseIds = [
  'handoff-dirty-draft', 'handoff-inflight-newer-edit', 'handoff-composition-blocked', 'handoff-save-failed',
  'handoff-stale-conflict', 'handoff-connection-replaced', 'template-replace-page', 'template-insert-pages',
] as const;
export const m6HandoffStages = m6HandoffCaseIds.map(id => `M6 Agent handoff: ${id}`);
const MODEL = 'poster-m6-explicit-model-fixture', PREFIX = 'm6-agent-handoff/';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const equal = (actual: unknown, expected: unknown, reason: string) => assert.deepEqual(json(actual), json(expected), `M6 handoff: ${reason}`);
const hex = (value: unknown) => assert(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'M6 handoff: invalid digest');
const integer = (value: unknown) => assert(Number.isSafeInteger(value) && Number(value) >= 0, 'M6 handoff: invalid version or counter');
const array = (value: unknown): Row[] => { assert(Array.isArray(value), 'M6 handoff: missing array'); return value; };
const unique = (values: unknown[], reason: string) => assert.equal(new Set(values).size, values.length, `M6 handoff: duplicate ${reason}`);
function caseReferences(value: unknown, caseId: string): Row[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(item => caseReferences(item, caseId));
  const record = value as Row;
  if ('path' in record && 'sha256' in record && 'byteLength' in record) {
    assert(typeof record.path === 'string' && record.path.startsWith(`${PREFIX}${caseId}/`), 'M6 handoff: artifact belongs to another case');
    return [record];
  }
  return Object.values(record).flatMap(item => caseReferences(item, caseId));
}

async function file(read: ReadBound, ref: Row): Promise<Buffer> {
  assert(ref && typeof ref.path === 'string' && ref.path.startsWith(PREFIX), 'M6 handoff: missing or cross-suite file reference');
  const bytes = await read(ref.path); integer(ref.byteLength); hex(ref.sha256);
  assert.equal(bytes.length, ref.byteLength, 'M6 handoff: file length mismatch');
  assert.equal(hash(bytes), ref.sha256, 'M6 handoff: file digest mismatch');
  return bytes;
}
async function raw(read: ReadBound, ref: Row): Promise<any> { return JSON.parse((await file(read, ref)).toString('utf8')); }

function version(rows: Row[], at: number): Row {
  integer(at); const found = rows.filter(row => row.versionIdx === at);
  assert.equal(found.length, 1, 'M6 handoff: missing or duplicate formal version'); return found[0];
}
function descendants(scene: PosterDraftSceneV4, pageId: string): string[] {
  const pending = [...scene.pages[pageId].childIds], result: string[] = [];
  while (pending.length) { const id = pending.pop()!; result.push(id); const element = scene.elements[id]; if (element.type === 'group') pending.push(...element.childIds); }
  return result;
}

function checkResult(result: Row, readResult: Row, scene: PosterDraftSceneV4, counter: number): void {
  assert.equal(result.version, counter, 'M6 handoff: check counter is not the round-local counter');
  const data = result.data;
  assert.equal(data.source, 'agent_working_copy'); assert.equal(data.complete, true);
  assert.equal(data.capability, 'structure+deterministic-text-layout');
  assert.equal(data.checkPolicy, POSTER_AGENT_CHECK_POLICY); assert.equal(data.scope, POSTER_AGENT_CHECK_SCOPE);
  assert.equal(data.engineVersion, `${TEXT_LAYOUT_POLICY};modules/${runtime.identity}`, 'M6 handoff: text runtime differs');
  equal(data.identity, readResult.data.identity, 'check identity differs from actual read');
  assert.equal(data.workingCopyDigest, readResult.data.workingCopyDigest);
  assert.equal(data.checkBasisDigest, agentCheckBasisDigest(data), 'M6 handoff: check basis cannot be recomputed');
  const text = visiblePageElements(scene).filter(item => item.element.type === 'text');
  const inputs = array(data.layoutInputs); unique(inputs.map(item => `${item.pageId}/${item.elementId}`), 'layout input');
  equal(inputs.map(item => ({ pageId: item.pageId, elementId: item.elementId })), text.map(item => ({ pageId: item.pageId, elementId: item.id })), 'layout inputs do not belong to visible text');
  inputs.forEach(item => hex(item.inputDigest)); array(data.findings);
  const ids = new Set<string>();
  for (const { element } of text) if (element.type === 'text' && 'defaultStyle' in element) { ids.add(element.defaultStyle.fontId); element.runs.forEach(run => ids.add(run.style.fontId)); }
  const fonts = array(data.fontDigests); unique(fonts.map(item => item.fontId), 'font');
  equal(fonts.map(item => item.fontId).sort(), [...ids].sort(), 'font coverage differs from actual text');
  for (const font of fonts) {
    const instance = scene.fonts[font.fontId]; assert(instance, 'M6 handoff: unknown checked font');
    if (instance.kind === 'builtin') {
      const source = builtinFontsForVersion(4)[font.fontId]; assert(source, 'M6 handoff: unknown builtin font');
      assert.equal(font.sha256, source.digest, 'M6 handoff: changed builtin font bytes');
      equal(font.axes, font.fontId === 'noto-serif-regular' || font.fontId === 'noto-serif-bold' ? { wght: source.weight } : {}, 'changed builtin font axes');
    } else {
      assert.equal(font.sha256, scene.fontSources[instance.sourceId].digest);
      assert(font.axes && typeof font.axes === 'object' && !Array.isArray(font.axes));
      Object.values(font.axes).forEach(value => assert(typeof value === 'number' && Number.isFinite(value)));
    }
  }
}

/** Reads only bytes already bound by this run's E2E manifest. This verifier never
 * starts a model, Host, or layout engine and never treats a row count as proof. */
export async function verifyM6AgentHandoff(read: ReadBound, completed: { name: string }[], provenance: BrowserProvenance,
  registration: M6HandoffRegistration): Promise<Row> {
  const evidence = JSON.parse((await read(`${PREFIX}evidence.json`)).toString('utf8')) as Row;
  assert.equal(evidence.schemaVersion, 1); assert.equal(evidence.status, 'passed');
  equal(evidence.caseIds, [...m6HandoffCaseIds], 'case inventory incomplete, duplicated or out of order');
  equal(evidence.checkNames, m6HandoffStages, 'stage inventory incomplete, duplicated or out of order');
  const cases = array(evidence.cases);
  equal(cases.map(row => row.caseId), [...m6HandoffCaseIds], 'cases incomplete, duplicated or out of order');
  equal(cases.map(row => row.name), m6HandoffStages, 'case names differ');
  equal(completed.filter(row => row.name.startsWith('M6 Agent handoff: ')).map(row => row.name), m6HandoffStages, 'top-level stages differ');
  equal(evidence.provenance, provenance, 'Host, browser or runtime differs'); equal(evidence.browser, provenance.browser, 'browser differs');
  equal(evidence.artifactHashes, registration.artifactHashes, 'registered build differs');
  assert.equal(evidence.documentType, registration.documentType); assert.equal(evidence.contractIdx, registration.contractIdx);
  equal(evidence.fixture, { kind: 'explicit-local-model-fixture', model: MODEL, externalModelValidated: false, modelMode: 'local-test-fixture', modelConfigured: false }, 'fixture identity differs');
  assert.equal(evidence.error, undefined);
  for (const diagnostic of array(evidence.diagnostics)) {
    assert(m6HandoffCaseIds.includes(diagnostic.caseId), 'M6 handoff: diagnostic belongs to another case');
    assert(['existing Host CSP probe', 'real stale-base CAS rejection'].includes(diagnostic.attribution), 'M6 handoff: unexpected browser diagnostic');
    if (diagnostic.attribution === 'existing Host CSP probe') {
      assert(registration.urls, 'M6 handoff: Host CSP attribution requires the actual registered portal');
      assert(expectedHostCspConsole(provenance.browser.name, diagnostic.text, diagnostic.url, registration.urls.portal));
    }
    else { assert.equal(diagnostic.caseId, 'handoff-stale-conflict'); assert(expectedHttpConsole(provenance.browser.name, diagnostic.text, 409)); }
  }
  const runtimeEvidence = await raw(read, evidence.runtimeIdentity);
  assert.equal(runtimeEvidence.engineVersion, `${TEXT_LAYOUT_POLICY};modules/${runtime.identity}`);
  equal(runtimeEvidence.runtimeManifest, runtime, 'runtime manifest differs');
  equal(runtimeEvidence.builtinFontHashes, Object.fromEntries(Object.entries(builtinFontsForVersion(4)).map(([id, font]) => [id, font.digest])), 'actual builtin font bytes differ');
  assert.equal(registration.modelConfigured, false, 'M6 handoff: local fake key is not an external credential');
  assert.equal(registration.modelMode, 'local-test-fixture'); equal(registration.localModelFixture, { provider: 'anthropic', model: MODEL }, 'registration fixture differs');
  unique(cases.map(row => row.documentId), 'document'); unique(cases.map(row => row.threadId), 'thread');
  for (const row of cases) {
    assert(typeof row.documentId === 'string' && row.documentId && typeof row.threadId === 'string' && row.threadId);
    for (const ref of caseReferences(row, row.caseId)) await file(read, ref);
    const detail = row.detail; assert(detail && typeof detail === 'object');
    for (const point of [row.baseline, row.final]) {
      for (const key of ['document', 'versions', 'thread']) equal(point[key], await raw(read, point.raw[key]), `raw ${key} differs`);
      assert.equal(point.document.documentId, row.documentId); assert.equal(point.document.documentType, registration.documentType);
      assert.equal(point.thread.threadId, row.threadId); array(point.thread.comments); array(point.thread.replies);
      const versions = array(point.versions); unique(versions.map(value => value.versionIdx), 'formal version');
      version(versions, point.document.currentVersionIdx);
      equal(versions.map(item => item.versionIdx), Array.from({ length: point.document.currentVersionIdx + 1 }, (_, index) => index), 'formal version inventory differs');
      for (const item of versions) { integer(item.versionIdx); assert.equal(item.documentContractIdx, registration.contractIdx); assert(typeof item.submissionId === 'string' && item.submissionId); }
    }
    for (const item of row.baseline.versions) equal(version(row.final.versions, item.versionIdx), item, 'an existing formal version changed');
    const resources = array(row.resources), resourceBytes = new Map<Row, Uint8Array>();
    for (const resource of resources) {
      const bytes = await file(read, resource.file); resourceBytes.set(resource, bytes);
      assert(['image', 'font'].includes(resource.kind)); assert(typeof resource.assetId === 'string' && resource.assetId);
      if (resource.blobHash !== undefined) {
        // The pinned Host uses the blob client's default 32 MiB chunk size.
        // Poster resources are bounded to 6 MiB, so these roots are single nodes
        // with no child refs. A CAS root includes the header and content type;
        // file.sha256 and the photo manifest separately bind the payload bytes.
        assert(bytes.length <= POSTER_LIMITS_V4.totalResourceBytes && bytes.length <= 32 * 1024 * 1024, 'M6 handoff: resource exceeds single-node evidence scope');
        assert(typeof resource.mediaType === 'string' && resource.mediaType, 'M6 handoff: missing CAS content type');
        const digest = await computeNodeDigest(encodeHeader(bytes.length, resource.mediaType, 0), resource.mediaType, [], bytes);
        assert.equal(resource.blobHash, hashToHex(digest), 'M6 handoff: CAS blob differs from canonical resource node');
      }
      if (resource.catalogPhotoId !== undefined) {
        const photo = photos.find(item => item.id === resource.catalogPhotoId); assert(photo, 'M6 handoff: unknown photo source');
        assert.equal(hash(bytes), photo.sha256, 'M6 handoff: photo is not the pinned source'); assert.equal(bytes.length, photo.byteLength); assert.equal(resource.mediaType, photo.mediaType);
      }
    }
    const snapshots = new Map<number, { scene: PosterDraftSceneV4; assets: LocalAssetBytes; digest: string; snapshot: PosterSnapshotV4 }>();
    for (const item of array(row.snapshots)) {
      integer(item.versionIdx); assert(!snapshots.has(item.versionIdx), 'M6 handoff: duplicate snapshot');
      version(row.final.versions, item.versionIdx);
      const decoded = decodeSValue(await file(read, item.file)); assertPosterSnapshot(decoded); assert.equal(decoded.schemaVersion, 4);
      const snapshot = decoded as PosterSnapshotV4, scene = toDraftScene(snapshot) as PosterDraftSceneV4, assets: LocalAssetBytes = {};
      for (const [kind, entries] of [['image', snapshot.assets], ['font', snapshot.fontSources]] as const) for (const [assetId, resource] of Object.entries(entries)) {
        assert(isSBlob(resource.blob), 'M6 handoff: formal asset is not an SDK SBlob');
        const found = resources.filter(value => value.assetId === assetId && value.kind === kind && value.blobHash === resource.blob.hash);
        assert(found.length > 0, 'M6 handoff: formal resource has no actual CAS download');
        const bytes = resourceBytes.get(found[0])!;
        for (const value of found) { assert.equal(value.mediaType, resource.mediaType); assert.equal(resourceBytes.get(value)!.length, resource.byteLength); equal([...resourceBytes.get(value)!], [...bytes], 'contradictory resource downloads'); }
        assets[assetId] = bytes;
      }
      snapshots.set(item.versionIdx, { scene, assets, digest: workingCopyIdentity(scene, assets).digest, snapshot });
    }
    const snap = (at: number) => { const result = snapshots.get(at); assert(result, `M6 handoff: missing raw snapshot v${at}`); return result; };
    snap(row.baseline.document.currentVersionIdx); snap(row.final.document.currentVersionIdx);
    const natives = new Map<string, { scene: PosterDraftSceneV4; assets: LocalAssetBytes; digest: string }>();
    for (const item of array(row.nativeFiles)) {
      assert(!natives.has(item.purpose), 'M6 handoff: duplicate native purpose');
      const native = await importNativePoster(await file(read, item.file)); assert.equal(native.scene.schemaVersion, 4);
      const digest = workingCopyIdentity(native.scene, native.assets).digest;
      assert.equal(item.workingCopyDigest, digest, 'M6 handoff: native digest differs'); natives.set(item.purpose, { ...native, scene: native.scene as PosterDraftSceneV4, digest });
    }
    const drafts = new Map<string, ReturnType<typeof decodeDraft>>(), draftBytes = new Map<string, Buffer>();
    for (const item of array(row.drafts)) {
      assert(!drafts.has(item.purpose), 'M6 handoff: duplicate draft purpose'); integer(item.baseVersionIdx);
      const bytes = await file(read, item.file), decoded = decodeDraft(bytes); assert.equal(decoded.state.version, 4); assert.equal(item.format, 'unidocs.poster.draft/v4');
      draftBytes.set(item.purpose, bytes);
      assert.deepEqual(decoded.missingSavedAssetIds, []); drafts.set(item.purpose, decoded);
    }
    const agentRuns = array(row.traffic.agentRuns), versionPosts = array(row.traffic.versionPosts);
    const traffic = [...agentRuns, ...versionPosts]; unique(traffic.map(item => item.sequence), 'traffic sequence');
    for (const item of traffic) { integer(item.sequence); assert.equal(item.method, 'POST'); integer(item.status); }
    agentRuns.forEach(item => assert.equal(item.endpoint, 'agent-runs')); versionPosts.forEach(item => assert.equal(item.endpoint, 'versions'));
    for (const posted of versionPosts.filter(item => item.status >= 200 && item.status < 300)) {
      const saved = version(row.final.versions, posted.response?.versionIdx);
      assert.equal(posted.observedCurrentVersionIdx, saved.parentVersionIdx, 'M6 handoff: actual human save used another base');
      assert.equal(saved.versionIdx, saved.parentVersionIdx + 1);
    }
    const positive = ['handoff-dirty-draft', 'handoff-inflight-newer-edit', 'template-replace-page', 'template-insert-pages'].includes(row.caseId);
    if (!positive) {
      assert.equal(row.operator, undefined, 'M6 handoff: blocked handoff produced a model observation'); assert.deepEqual(agentRuns, []);
      assert.equal(detail.modelCallsBefore, 0); assert.equal(detail.modelCallsAfter, 0);
      assert.equal(detail.settled?.kind, 'preparation-rejected'); assert(typeof detail.settled.message === 'string' && detail.settled.message);
      equal(row.final.thread, row.baseline.thread, 'blocked handoff changed the actual thread');
      assert.equal(row.final.document.runningSince, null); equal(row.final.document.lastRun, row.baseline.document.lastRun, 'blocked handoff changed the real run result');
      assert.equal(detail.formalBefore, row.baseline.document.currentVersionIdx); assert.equal(detail.formalAfter, row.final.document.currentVersionIdx);
      const purposes = detail.preservedDraftPurposes; assert(Array.isArray(purposes) && purposes.length === 2 && purposes[0] !== purposes[1], 'M6 handoff: missing preserved draft pair');
      const before = drafts.get(purposes[0]), after = drafts.get(purposes[1]); assert(before && after);
      equal(workingCopyIdentity(before.state.scene, before.bytes), workingCopyIdentity(after.state.scene, after.bytes), 'blocked handoff lost original draft bytes');
      if (row.caseId === 'handoff-composition-blocked') {
        const { artifact, ...input } = detail.input;
        equal(input, await raw(read, artifact), 'composition input observation differs');
        assert(typeof detail.input.valueBefore === 'string' && detail.input.valueBefore);
        assert.notEqual(detail.input.valueBefore, detail.input.valueAfterRejection);
        assert.equal(detail.input.valueAfterRejection, detail.input.valueAfterCompositionEnd);
        assert.equal(detail.input.syntheticCompositionEvents, true); assert.equal(detail.input.physicalImeValidated, false);
        const element = before.state.scene.elements[detail.input.elementId]; assert(element?.type === 'text'); assert.equal(element.text, detail.input.valueBefore);
        assert.equal(detail.formalAfter, detail.formalBefore); assert.deepEqual(versionPosts, []);
      } else if (row.caseId === 'handoff-save-failed') {
        equal(detail.fault, { kind: 'indexeddb-transaction-abort', armed: false, count: 1 }, 'save failure was not the actual armed transaction abort');
        assert.equal(detail.formalAfter, detail.formalBefore); assert.deepEqual(versionPosts, []);
        assert.deepEqual(draftBytes.get(purposes[1]), draftBytes.get(purposes[0]), 'M6 handoff: aborted transaction changed durable draft bytes');
      } else if (row.caseId === 'handoff-stale-conflict') {
        assert.equal(detail.rivalCommittedVersionIdx, detail.formalBefore + 1); assert.equal(detail.formalAfter, detail.rivalCommittedVersionIdx);
        assert(versionPosts.some(item => item.status >= 200 && item.status < 300 && item.response?.versionIdx === detail.rivalCommittedVersionIdx), 'M6 handoff: conflict has no real rival commit');
        assert.notEqual(snap(detail.formalAfter).digest, workingCopyIdentity(after.state.scene, after.bytes).digest, 'M6 handoff: conflict overwrote the rival with the local branch');
      } else {
        assert.equal(detail.connection?.oldFrameDetached, true); assert.equal(detail.connection?.newFrameLoaded, true);
        integer(detail.connection.heldDocumentResponses); assert(detail.connection.heldDocumentResponses >= 2);
        const pending = await raw(read, detail.connection.pendingRefresh);
        assert.equal(pending.notice, '正在刷新文档版本…');
        assert.equal(pending.fault?.holdSnapshot, true); integer(pending.fault.snapshotHolds); assert(pending.fault.snapshotHolds >= 1);
        assert.equal(pending.busy, 'true'); assert.equal(pending.iframeCount, 0, 'M6 handoff: stale connection exposed during parent refresh');
        assert.equal(detail.formalBefore, 0); assert.equal(detail.formalAfter, 1);
        equal(versionPosts.filter(item => item.status >= 200 && item.status < 300).map(item => item.response.versionIdx), [1], 'connection replacement has no real pre-save');
        const fresh = natives.get(detail.freshNativePurpose), captured = natives.get(detail.beforeNativePurpose); assert(fresh && captured, 'M6 handoff: missing replacement connection readback');
        const retainedDigest = workingCopyIdentity(after.state.scene, after.bytes).digest;
        assert.equal(snap(1).digest, retainedDigest, 'M6 handoff: replacement connection formal content differs from preserved draft');
        assert.equal(fresh.digest, retainedDigest); assert.equal(captured.digest, retainedDigest);
      }
      continue;
    }
    assert.equal(agentRuns.length, 1, 'M6 handoff: positive case must issue one actual Agent request'); assert(agentRuns[0].status >= 200 && agentRuns[0].status < 300);
    assert.equal(agentRuns[0].response?.delivery, 'accepted'); assert(typeof agentRuns[0].response?.runId === 'string' && agentRuns[0].response.runId);
    assert.equal(detail.settled?.kind, 'operator-succeeded'); assert.equal(detail.settled.runId, agentRuns[0].response.runId);
    assert.equal(row.final.document.runningSince, null); assert.equal(row.final.document.lastRun?.runId, agentRuns[0].response.runId); assert.equal(row.final.document.lastRun?.outcome, 'succeeded');
    const operator = await raw(read, row.operator); assert.equal(operator.kind, 'explicit-local-model-fixture'); assert.equal(operator.model, MODEL);
    assert.equal(operator.documentId, row.documentId); assert.equal(operator.threadId, row.threadId);
    assert.equal(operator.formalVersionIdx, detail.formalVersionIdx); integer(detail.formalVersionIdx);
    assert.equal(operator.completed, true); assert.deepEqual(operator.errors, []);
    assert.equal(detail.modelCallsBefore, 0); assert.equal(detail.modelCallsAfter, operator.modelCalls);
    const template = row.caseId.startsWith('template-'), names = template
      ? ['read_document', 'get_templates', 'check_document', 'apply_template_pages', 'read_document', 'check_document', 'check_document', 'reply']
      : ['read_document', 'get_templates', 'check_document', 'check_document', 'reply'];
    const calls = array(operator.calls); equal(calls.map(call => call.name), names, 'actual SDK call order differs'); unique(calls.map(call => call.toolCallId), 'tool call ID');
    calls.forEach(call => assert(typeof call.toolCallId === 'string' && call.toolCallId)); assert.equal(operator.modelCalls, calls.length + 1);
    for (const name of ['read_document', 'get_templates', 'check_document']) equal(operator.toolSchemas[name], { type: 'object', additionalProperties: false, properties: {} }, 'query schema differs');
    equal(operator.toolSchemas.reply?.properties?.threadId?.enum, [row.threadId], 'tool schema permits another thread');
    assert.equal(calls[1].result.version, 0, 'M6 handoff: catalogue counter differs');
    for (const call of calls) {
      if (['read_document', 'get_templates', 'check_document'].includes(call.name)) equal(call.input, {}, 'query input differs');
      if (call.workingCopyVersion !== undefined) assert.equal(call.workingCopyVersion, call.result.version);
    }
    equal(operator.reads, calls.filter(call => call.name === 'read_document').map(call => call.result), 'reads differ from raw tool results');
    equal(operator.checks, calls.filter(call => call.name === 'check_document').map(call => call.result), 'checks differ from raw tool results');
    const formal = snap(detail.formalVersionIdx), fresh = natives.get(template ? detail.beforeNativePurpose : detail.freshNativePurpose); assert(fresh, 'M6 handoff: missing freshly saved native');
    assert.equal(fresh.digest, formal.digest, 'M6 handoff: freshly saved content differs from formal CBOR');
    const readResult = (call: Row, data: typeof formal, counter: number) => {
      assert.equal(call.result.version, counter, 'M6 handoff: read counter is not the round-local counter');
      equal(call.result.data.document, data.scene, 'actual SDK read differs from formal snapshot');
      equal(call.result.data.identity, workingCopyIdentity(data.scene, data.assets), 'SDK resource identity differs from actual bytes');
      assert.equal(call.result.data.workingCopyDigest, data.digest); assert.equal(call.result.data.pageCount, data.scene.pageOrder.length);
      equal(call.result.data.pageDirectory.map((item: Row) => ({ pageId: item.pageId, pageNumber: item.pageNumber, size: item.size })), data.scene.pageOrder.map((pageId, i) => ({ pageId, pageNumber: i + 1, size: data.scene.pages[pageId].size ?? data.scene.pageSize })), 'page directory differs');
      equal(call.result.data.source, { kind: 'agent_working_copy', base: 'latest_formal_snapshot_at_round_start', includesCurrentRoundEdits: true, includesBrowserDrafts: false }, 'SDK read boundary differs');
    };
    readResult(calls[0], formal, 0); assert(formal.scene.pages[row.targetPageId]);
    checkResult(calls[2].result, calls[0].result, formal.scene, 0);
    const reply = calls.at(-1)!; assert.equal(reply.input.threadId, row.threadId); assert.equal(reply.input.text, operator.replyText);
    equal(reply.result, { recorded: true, threadId: row.threadId }, 'reply tool did not record the intended thread');
    const newReplies = row.final.thread.replies.filter((item: Row) => !row.baseline.thread.replies.some((old: Row) => old.replyIdx === item.replyIdx));
    assert.equal(newReplies.length, 1); assert.equal(newReplies[0].content.text, operator.replyText); assert(typeof newReplies[0].submissionId === 'string' && newReplies[0].submissionId);
    assert.equal(newReplies[0].respondThroughCommentIdx, row.final.thread.comments.at(-1)?.commentIdx);
    if (!template) {
      equal(calls[3].result, calls[2].result, 'unchanged repeated check differs');
      assert.equal(row.final.document.currentVersionIdx, detail.formalVersionIdx);
      assert(formal.scene.pageOrder.length >= 2, 'M6 handoff: positive handoff must include multiple pages');
      assert(versionPosts.some(item => item.status >= 200 && item.status < 300 && item.sequence < agentRuns[0].sequence), 'M6 handoff: Agent started before a real save');
      if (row.caseId === 'handoff-inflight-newer-edit') {
        assert(versionPosts.filter(item => item.status >= 200 && item.status < 300 && item.sequence < agentRuns[0].sequence).length >= 2);
        assert.notEqual(snap(detail.formalVersionIdx - 1).digest, formal.digest, 'M6 handoff: in-flight save never captured distinct A and B');
        const captured = natives.get(detail.firstSavedNativePurpose), pending = drafts.get(detail.beforeDraftPurpose), post = natives.get(detail.postHandoffNativePurpose);
        assert(captured && pending && post); assert.equal(captured.digest, snap(detail.formalVersionIdx - 1).digest);
        assert.equal(workingCopyIdentity(pending.state.scene, pending.bytes).digest, formal.digest); assert.notEqual(post.digest, formal.digest);
        const gate = await raw(read, detail.gate); assert.equal(gate.agentRequests, 0); assert.equal(gate.modelCalls, 0); assert.equal(gate.formalVersionIdx, detail.formalVersionIdx - 1); assert.equal(gate.latestDraftPurpose, detail.beforeDraftPurpose); assert.equal(gate.fault.commitHolds, 1);
      } else {
        const before = natives.get(detail.beforeNativePurpose); assert(before); assert.equal(before.digest, formal.digest);
      }
      continue;
    }
    assert.equal(detail.beforeVersionIdx, detail.formalVersionIdx); assert.equal(detail.afterVersionIdx, detail.beforeVersionIdx + 1);
    assert.equal(row.final.document.currentVersionIdx, detail.afterVersionIdx);
    const after = snap(detail.afterVersionIdx); readResult(calls[4], after, 1);
    const nativeAfter = natives.get(detail.afterNativePurpose); assert(nativeAfter); assert.equal(nativeAfter.digest, after.digest);
    assert.notEqual(after.digest, formal.digest); checkResult(calls[5].result, calls[4].result, after.scene, 1);
    equal(calls[6].result, calls[5].result, 'post-edit repeated check differs'); assert.notEqual(calls[5].result.data.checkBasisDigest, calls[2].result.data.checkBasisDigest);
    const op = calls[3]; assert.equal(op.result.version, 1); assert.equal(op.result.success, true);
    equal(operator.toolSchemas.apply_template_pages?.required, ['templateId', 'templateVersion', 'targetPageId', 'application', 'idPrefix'], 'template tool schema differs');
    assert.equal(detail.mode, row.caseId.slice('template-'.length));
    equal(op.input.application, detail.mode === 'replace-page' ? { mode: 'replace-page', pageIndex: 2, sizePolicy: 'fit-current' } : { mode: 'insert-pages' }, 'template application differs from the intended case');
    assert.equal(op.input.targetPageId, row.targetPageId); assert.equal(op.input.idPrefix, detail.idPrefix);
    assert.equal(op.input.templateId, 'atelier-editorial-set');
    const known = POSTER_TEMPLATES.find(item => item.id === op.input.templateId); assert(known); assert.equal(op.input.templateVersion, known.version);
    const catalog = array(calls[1].result.data).find(item => item.id === known.id); assert(catalog); equal(catalog, { ...known, pageCount: 'pageCount' in known ? known.pageCount : 1 }, 'template catalogue differs');
    const catalogScene = instantiateTemplate(known.id);
    const parent = version(row.final.versions, detail.afterVersionIdx); assert.equal(parent.parentVersionIdx, detail.beforeVersionIdx);
    assert.equal(parent.submissionId, newReplies[0].submissionId, 'M6 handoff: template and reply came from different submissions');
    assert.equal(parent.authorAgentId, newReplies[0].authorAgentId);
    assert(array(parent.addressedComments).some(item => item.threadId === row.threadId && item.commentIdx === newReplies[0].respondThroughCommentIdx), 'M6 handoff: actual template commit did not address this comment');
    const preserve = formal.scene.pageOrder.filter(pageId => detail.mode === 'insert-pages' || pageId !== row.targetPageId);
    for (const pageId of preserve) { equal(after.scene.pages[pageId], formal.scene.pages[pageId], 'template changed a non-target page'); for (const id of descendants(formal.scene, pageId)) equal(after.scene.elements[id], formal.scene.elements[id], 'template changed a retained element'); }
    if (detail.mode === 'replace-page') {
      equal(after.scene.pageOrder, formal.scene.pageOrder, 'replacement changed stable page order');
      equal(effectivePageSize(after.scene, row.targetPageId), effectivePageSize(formal.scene, row.targetPageId), 'fit-current changed the target page size');
      assert.equal(after.scene.pages[row.targetPageId].name, catalogScene.pages[catalogScene.pageOrder[2]].name, 'M6 handoff: replacement applied another source page');
    }
    else {
      equal(after.scene.pageOrder.filter(pageId => formal.scene.pageOrder.includes(pageId)), formal.scene.pageOrder, 'insertion reordered existing pages');
      assert.equal(after.scene.pageOrder.length, formal.scene.pageOrder.length + catalog.pageCount);
      const start = formal.scene.pageOrder.indexOf(row.targetPageId) + 1;
      equal(after.scene.pageOrder.slice(0, start), formal.scene.pageOrder.slice(0, start), 'insertion changed anchor placement');
      equal(after.scene.pageOrder.slice(start + catalog.pageCount), formal.scene.pageOrder.slice(start), 'inserted set is not contiguous after its anchor');
      assert(after.scene.pageOrder.slice(start, start + catalog.pageCount).every(id => id.startsWith(`${detail.idPrefix}-`) && !formal.scene.pages[id]), 'M6 handoff: inserted page IDs do not belong to this operation');
      equal(after.scene.pageOrder.slice(start, start + catalog.pageCount).map(id => after.scene.pages[id].name), catalogScene.pageOrder.map(id => catalogScene.pages[id].name), 'inserted pages differ from the catalog order');
    }
    const expectedPhoto = TEMPLATE_PHOTOS[known.id]; assert(expectedPhoto, 'M6 handoff: template must include a real catalog photo');
    const photo = photos.find(item => item.id === expectedPhoto.resource)!;
    const actualPhotos = resources.filter(item => item.kind === 'image' && item.catalogPhotoId === photo.id && item.file.sha256 === photo.sha256 && item.blobHash !== undefined); assert(actualPhotos.length > 0);
    const imageIds = Object.entries(after.snapshot.assets).filter(([id, asset]) => actualPhotos.some(item => item.assetId === id && item.blobHash === asset.blob.hash)).map(([id]) => id); assert(imageIds.length > 0);
    assert(Object.values(after.scene.elements).some(element => element.type === 'image' && element.assetId && imageIds.includes(element.assetId) && element.slot?.state === 'filled'), 'M6 handoff: no editable filled photo');
    assert(Object.values(after.scene.elements).filter(element => element.type === 'text').length > 1, 'M6 handoff: template lost editable text');
  }
  return evidence;
}
