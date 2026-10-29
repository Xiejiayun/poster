import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PosterDraftScene, PosterDraftSceneV4, WorkingCopyIdentity } from '@unidocs/doctype-poster';
import { LOCAL_MODEL_FIXTURE_KEY, LOCAL_MODEL_FIXTURE_NAME } from '../../scripts/local-model-config.ts';

/** Explicit local integration model fixture.
 * Only the explicitly selected local model is scripted. Every tool result below
 * must arrive from the real SDK/Worker. This server has no Platform or CAS routes.
 */
export const M6_AGENT_FIXTURE_MODEL = LOCAL_MODEL_FIXTURE_NAME;
export const M6_AGENT_FIXTURE_KEY = LOCAL_MODEL_FIXTURE_KEY;

type JsonObject = Record<string, unknown>;
type ToolName = 'read_document' | 'get_templates' | 'check_document' | 'apply_template_pages' | 'reply';

export type M6AgentAction = { kind: 'read-only' } | {
  kind: 'template';
  mode: 'replace-page' | 'insert-pages';
  templateId: string;
  templateVersion: string;
  targetPageId: string;
  idPrefix: string;
  pageIndex?: number;
  sizePolicy?: 'adopt-source' | 'fit-current';
};

export interface M6AgentModelPlan {
  documentId: string;
  threadId: string;
  formalVersionIdx: number;
  expectedBefore: { scene: PosterDraftScene; workingCopyDigest: string };
  /** One action per round keeps the script below Poster's 12-iteration limit. */
  actions: readonly [M6AgentAction];
  replyText?: string;
}

export interface M6AgentReadResult {
  /** SDK working-copy counter; this is never the Host formal version. */
  version: number;
  data: {
    source: { kind: string; base: string; includesCurrentRoundEdits: boolean; includesBrowserDrafts: boolean };
    document: PosterDraftSceneV4;
    workingCopyDigest: string;
    identity: WorkingCopyIdentity;
    pageCount: number;
    pageDirectory: { pageId: string; pageNumber: number; size: { width: number; height: number } }[];
    [key: string]: unknown;
  };
}

export interface M6AgentCheckResult {
  version: number;
  data: {
    source: string;
    workingCopyDigest: string;
    identity: WorkingCopyIdentity;
    checkBasisDigest: string;
    complete: boolean;
    capability: string;
    engineVersion: string;
    fontDigests: { fontId: string; sha256: string }[];
    layoutInputs: { pageId: string; elementId: string; inputDigest: string }[];
    findings: unknown[];
    [key: string]: unknown;
  };
}

export interface M6AgentToolObservation {
  toolCallId: string;
  name: ToolName;
  input: JsonObject;
  /** Actual structuredContent received in the next provider request. */
  result: JsonObject;
  workingCopyVersion?: number;
}

export interface M6AgentModelObservation {
  kind: 'explicit-local-model-fixture';
  documentId: string;
  threadId: string;
  formalVersionIdx: number;
  model: typeof M6_AGENT_FIXTURE_MODEL;
  modelCalls: number;
  completed: boolean;
  toolSchemas: Record<string, JsonObject>;
  calls: M6AgentToolObservation[];
  reads: M6AgentReadResult[];
  checks: M6AgentCheckResult[];
  replyText: string;
  errors: string[];
}

export interface M6AgentModelFixture {
  readonly origin: string;
  readonly model: typeof M6_AGENT_FIXTURE_MODEL;
  readonly apiKey: typeof M6_AGENT_FIXTURE_KEY;
  readonly errors: readonly string[];
  registerPlan(plan: M6AgentModelPlan): void;
  observations(documentId?: string): M6AgentModelObservation[];
  assertComplete(threadId: string): M6AgentModelObservation;
  close(): Promise<void>;
}

interface AnthropicPart { type: string; text?: string; tool_use_id?: string; content?: AnthropicPart[] }
interface AnthropicRequest {
  model: string;
  tools: { name: string; input_schema: JsonObject }[];
  messages: { role: string; content: AnthropicPart[] }[];
}
interface Step { name: ToolName; input: JsonObject; version: number; phase?: 'before' | 'after' | 'repeat' }
interface PlanState { plan: M6AgentModelPlan; observation: M6AgentModelObservation; steps: Step[]; issued: number; busy: boolean }
const hexDigest = /^[a-f0-9]{64}$/;
class FixtureValidationError extends Error {}
const own = (value: unknown): JsonObject => {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Fixture expected a JSON object');
  return value as JsonObject;
};
const same = (actual: unknown, expected: unknown, message: string): void => {
  // Avoid putting document content into an assertion's error message or report.
  try { assert.deepEqual(actual, expected); } catch { throw new FixtureValidationError(message); }
};
const parseJson = (text: string, message: string): unknown => {
  try { return JSON.parse(text); } catch { throw new FixtureValidationError(message); }
};
const copy = <T>(value: T): T => structuredClone(value);
const callId = (state: PlanState, index: number) => `toolu_m6_${createHash('sha256').update(state.plan.threadId).digest('hex').slice(0, 16)}_${index}`;

function makeSteps(plan: M6AgentModelPlan, replyText: string): Step[] {
  const action = plan.actions[0];
  const steps: Step[] = [
    { name: 'read_document', input: {}, version: 0, phase: 'before' },
    { name: 'get_templates', input: {}, version: 0 },
    { name: 'check_document', input: {}, version: 0, phase: 'before' },
  ];
  if (action.kind === 'template') {
    const application: JsonObject = { mode: action.mode };
    if (action.pageIndex !== undefined) application.pageIndex = action.pageIndex;
    if (action.sizePolicy !== undefined) application.sizePolicy = action.sizePolicy;
    steps.push(
      { name: 'apply_template_pages', input: {
        templateId: action.templateId, templateVersion: action.templateVersion,
        targetPageId: action.targetPageId, idPrefix: action.idPrefix, application,
      }, version: 1 },
      { name: 'read_document', input: {}, version: 1, phase: 'after' },
      { name: 'check_document', input: {}, version: 1, phase: 'after' },
      { name: 'check_document', input: {}, version: 1, phase: 'repeat' },
    );
  } else {
    steps.push({ name: 'check_document', input: {}, version: 0, phase: 'repeat' });
  }
  steps.push({ name: 'reply', input: { threadId: plan.threadId, text: replyText }, version: action.kind === 'template' ? 1 : 0 });
  return steps;
}

function validateSchemas(body: AnthropicRequest, state: PlanState): void {
  assert(Array.isArray(body.tools), 'Fixture did not receive tool schemas');
  const schemas = Object.fromEntries(body.tools.map(tool => [tool.name, own(tool.input_schema)]));
  assert.equal(Object.keys(schemas).length, body.tools.length, 'Fixture received duplicate tool names');
  for (const name of ['read_document', 'get_templates', 'check_document']) {
    same(schemas[name], { type: 'object', additionalProperties: false, properties: {} }, `Unexpected ${name} schema`);
  }
  const operations = own(own(schemas.apply_operations?.properties).operations);
  assert.equal(operations.maxItems, 4096, 'Fixture expected the v4 operations budget');
  const alternatives = own(operations.items).oneOf;
  assert(Array.isArray(alternatives), 'Fixture expected operation variants');
  const operationNames = alternatives.map(value => own(own(own(value).properties).type).const);
  for (const name of ['setTextRangeStyle', 'setTextFlow', 'setPathGeometry', 'resizePages']) {
    assert(operationNames.includes(name), `Fixture did not receive v4 operation ${name}`);
  }
  const template = own(schemas.apply_template_pages), properties = own(template.properties);
  same(template.required, ['templateId', 'templateVersion', 'targetPageId', 'application', 'idPrefix'], 'Unexpected template tool required fields');
  const applications = own(properties.application).anyOf;
  assert(Array.isArray(applications), 'Fixture expected template application variants');
  same(applications.map(value => own(own(own(value).properties).mode).const), ['replace-page', 'insert-pages'], 'Unexpected template modes');
  const allowedThreads = own(own(schemas.reply?.properties).threadId).enum;
  same(allowedThreads, [state.plan.threadId], 'Fixture requires exactly its registered thread in this round');
  const action = state.plan.actions[0];
  if (action.kind === 'template') {
    const templateIds = own(properties.templateId).enum;
    assert(Array.isArray(templateIds) && templateIds.includes(action.templateId), 'Planned template is absent from the actual tool schema');
  }
  if (Object.keys(state.observation.toolSchemas).length) same(schemas, state.observation.toolSchemas, 'Tool schemas changed within one fixture round');
  else state.observation.toolSchemas = copy(schemas);
}

function validateRoundPrompt(body: AnthropicRequest, state: PlanState): void {
  const texts = body.messages.filter(message => message.role === 'user')
    .flatMap(message => message.content.filter(part => part.type === 'text').map(part => part.text ?? ''));
  const prompt = texts.findLast(text => text.includes('本轮需要处理的讨论如下；'));
  assert(prompt, 'Fixture did not receive the real SDK round prompt');
  const firstLine = prompt.split('\n')[0];
  const version = /当前版本 v(\d+)。$/.exec(firstLine);
  assert(version, 'Fixture round prompt did not name a formal version');
  assert.equal(Number(version[1]), state.plan.formalVersionIdx, 'SDK round formal version differs from the committed Host version');
  const json = /```json\n([\s\S]*?)\n```/.exec(prompt);
  assert(json, 'Fixture round prompt has no thread JSON');
  const parsed = own(parseJson(json[1], 'Fixture round prompt contains malformed thread JSON'));
  assert(Array.isArray(parsed.threads), 'Fixture round prompt threads are missing');
  same(parsed.threads.map(thread => own(thread).threadId), [state.plan.threadId], 'SDK prompt selected another thread');
}

function structuredResult(body: AnthropicRequest, id: string): JsonObject {
  const parts = body.messages.flatMap(message => message.content).filter(part => part.type === 'tool_result' && part.tool_use_id === id);
  assert.equal(parts.length, 1, 'Expected exactly one real tool result for the issued call');
  assert(Array.isArray(parts[0].content), 'Tool result content is missing');
  const values: JsonObject[] = [];
  for (const part of parts[0].content) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    let value: unknown;
    try { value = JSON.parse(part.text); } catch { continue; }
    if (value && typeof value === 'object' && !Array.isArray(value)) values.push(value as JsonObject);
  }
  assert.equal(values.length, 1, 'Tool result has no unique structured JSON payload');
  assert(!('error' in values[0]), 'The real SDK returned a tool error');
  return values[0];
}

function validateResult(body: AnthropicRequest, state: PlanState): void {
  if (!state.issued) return;
  const step = state.steps[state.issued - 1], id = callId(state, state.issued - 1);
  const result = structuredResult(body, id), observation = state.observation;
  if (step.name !== 'reply') assert.equal(result.version, step.version, 'Unexpected SDK working-copy counter');
  if (step.name === 'read_document') {
    const read = result as unknown as M6AgentReadResult, data = own(read.data), scene = own(data.document);
    assert.equal(scene.schemaVersion, 4, 'Fixture expected a complete v4 scene');
    assert(Array.isArray(scene.pageOrder) && scene.pageOrder.length > 0, 'Actual read scene has no pages');
    for (const key of ['pages', 'elements', 'assets', 'fontSources', 'fonts']) own(scene[key]);
    same(data.source, { kind: 'agent_working_copy', base: 'latest_formal_snapshot_at_round_start', includesCurrentRoundEdits: true, includesBrowserDrafts: false }, 'Unexpected read source boundary');
    assert(typeof data.workingCopyDigest === 'string' && hexDigest.test(data.workingCopyDigest), 'Actual read has no working-copy digest');
    const identity = own(data.identity);
    assert.equal(identity.policy, 'poster-working-copy/1', 'Unexpected working-copy identity policy');
    assert.equal(identity.digest, data.workingCopyDigest, 'Read identity and digest disagree');
    assert(Array.isArray(identity.resources), 'Read identity has no resource digests');
    assert.equal(data.pageCount, read.data.document.pageOrder.length, 'Read page count differs from the full scene');
    same(read.data.pageDirectory.map(page => ({ pageId: page.pageId, pageNumber: page.pageNumber, size: page.size })),
      read.data.document.pageOrder.map((pageId, index) => ({ pageId, pageNumber: index + 1, size: read.data.document.pages[pageId].size ?? read.data.document.pageSize })), 'Read page directory differs from the full scene');
    if (step.phase === 'before') {
      same(read.data.document, state.plan.expectedBefore.scene, 'Actual Operator scene differs from the committed Host snapshot');
      assert.equal(read.data.workingCopyDigest, state.plan.expectedBefore.workingCopyDigest, 'Actual Operator digest differs from the committed Host snapshot');
    } else {
      assert.notEqual(read.data.workingCopyDigest, state.plan.expectedBefore.workingCopyDigest, 'Template operation did not change actual working-copy content');
    }
    observation.reads.push(copy(read));
  } else if (step.name === 'get_templates') {
    assert(Array.isArray(result.data), 'Actual template catalogue is not an array');
    const action = state.plan.actions[0];
    if (action.kind === 'template') {
      const selected = result.data.map(own).find(template => template.id === action.templateId);
      assert(selected, 'Planned template is absent from the actual catalogue');
      assert.equal(selected.version, action.templateVersion, 'Planned template version differs from the actual catalogue');
      assert(Number.isInteger(selected.pageCount) && Number(selected.pageCount) > 0, 'Actual template catalogue has no page count');
      if (action.pageIndex !== undefined) assert(action.pageIndex < Number(selected.pageCount), 'Planned template page does not exist');
    }
  } else if (step.name === 'apply_template_pages') {
    assert.equal(result.success, true, 'Actual template tool did not succeed');
  } else if (step.name === 'check_document') {
    const check = result as unknown as M6AgentCheckResult, data = own(check.data), read = observation.reads.at(-1);
    assert(read, 'Actual check arrived before any actual read');
    assert.equal(data.source, 'agent_working_copy', 'Unexpected check source');
    assert.equal(data.complete, true, 'Actual Worker check is incomplete');
    assert.equal(data.capability, 'structure+deterministic-text-layout', 'Actual Worker did not execute deterministic text layout');
    assert(typeof data.engineVersion === 'string' && data.engineVersion.length > 0, 'Actual check has no engine identity');
    assert.equal(data.workingCopyDigest, read.data.workingCopyDigest, 'Actual check belongs to different content');
    same(data.identity, read.data.identity, 'Actual check resource identity differs from actual read');
    assert(typeof data.checkBasisDigest === 'string' && hexDigest.test(data.checkBasisDigest), 'Actual check has no basis digest');
    for (const key of ['fontDigests', 'layoutInputs', 'findings']) assert(Array.isArray(data[key]), `Actual check is missing ${key}`);
    const fontIds = new Set<string>();
    for (const font of check.data.fontDigests) {
      assert(typeof font.fontId === 'string' && font.fontId.length > 0, 'Actual check has an invalid font ID');
      assert(typeof font.sha256 === 'string' && hexDigest.test(font.sha256), 'Actual check has an invalid font digest');
      assert(!fontIds.has(font.fontId), 'Actual check has duplicate font digests');
      fontIds.add(font.fontId);
    }
    for (const input of check.data.layoutInputs) {
      assert(typeof input.inputDigest === 'string' && hexDigest.test(input.inputDigest), 'Actual check has an invalid layout input digest');
      assert(read.data.document.pages[input.pageId], 'Actual layout input names a missing page');
      const element = read.data.document.elements[input.elementId];
      assert(element?.type === 'text', 'Actual layout input names a missing or non-text element');
      for (const fontId of [element.defaultStyle.fontId, ...element.runs.map(run => run.style.fontId)]) {
        assert(fontIds.has(fontId), 'Actual checked text uses a font missing from the check font digests');
      }
    }
    if (step.phase === 'after') {
      assert(data.checkBasisDigest !== observation.checks[0]?.data.checkBasisDigest, 'Template operation did not change the actual check basis');
      assert(check.data.fontDigests.length > 0 && check.data.layoutInputs.length > 0, 'Template check did not inspect text with actual fonts');
    }
    if (step.phase === 'repeat') same(check, observation.checks.at(-1), 'Unchanged actual Worker check is not deterministic');
    observation.checks.push(copy(check));
  } else {
    same(result, { recorded: true, threadId: state.plan.threadId }, 'Actual SDK did not record the intended reply');
  }
  observation.calls.push({ toolCallId: id, name: step.name, input: copy(step.input), result: copy(result),
    ...(typeof result.version === 'number' ? { workingCopyVersion: result.version } : {}) });
}

async function requestJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk); size += bytes.length;
    assert(size <= 32 * 1024 * 1024, 'Fixture model request exceeded 32 MiB');
    chunks.push(bytes);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'), 'Fixture model request contains malformed JSON');
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body));
}

export async function createM6AgentModelFixture(): Promise<M6AgentModelFixture> {
  const plans = new Map<string, PlanState>();
  const unmatchedErrors: string[] = [];
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 30_000 }, (request, response) => {
    let state: PlanState | undefined, locked = false;
    void (async () => {
      assert(request.method === 'POST', 'Fixture only supports model POST requests');
      assert(request.url === '/v1/messages', 'Fixture has no Host, Platform, or CAS route');
      assert(request.headers['x-api-key'] === M6_AGENT_FIXTURE_KEY, 'Fixture accepts only the explicit fake test key');
      const body = own(await requestJson(request)) as unknown as AnthropicRequest;
      assert(body.model === M6_AGENT_FIXTURE_MODEL, 'Fixture accepts only the explicit test model');
      assert(Array.isArray(body.messages) && Array.isArray(body.tools), 'Malformed fixture model request');
      const reply = body.tools.find(tool => tool.name === 'reply');
      const threads = own(own(own(reply?.input_schema).properties).threadId).enum;
      assert(Array.isArray(threads) && threads.length === 1 && typeof threads[0] === 'string', 'Fixture requires one real claimed thread');
      state = plans.get(threads[0]);
      assert(state, 'No fixture plan is registered for the actual claimed thread');
      assert(!state.busy && !state.observation.completed, 'Fixture received an overlapping or repeated round');
      state.busy = true; locked = true;
      state.observation.modelCalls++;
      validateSchemas(body, state);
      validateRoundPrompt(body, state);
      validateResult(body, state);
      const step = state.steps[state.issued];
      if (step) {
        const id = callId(state, state.issued++);
        send(response, 200, { content: [{ type: 'tool_use', id, name: step.name, input: step.input }], stop_reason: 'tool_use' });
      } else {
        state.observation.completed = true;
        send(response, 200, { content: [{ type: 'text', text: 'Explicit local model fixture complete; real SDK tool results verified.' }], stop_reason: 'end_turn' });
      }
    })().catch(error => {
      // Do not retain request headers, raw provider bodies, or assertion diffs.
      const message = error instanceof assert.AssertionError
        ? (error.generatedMessage ? 'Fixture validation failed' : error.message.split('\n')[0])
        : error instanceof FixtureValidationError ? error.message : 'Fixture validation failed';
      if (state) state.observation.errors.push(message); else unmatchedErrors.push(message);
      send(response, 500, { type: 'error', error: { type: 'fixture_validation_error', message } });
    }).finally(() => { if (state && locked) state.busy = false; });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin, model: M6_AGENT_FIXTURE_MODEL, apiKey: M6_AGENT_FIXTURE_KEY,
    get errors() { return [...unmatchedErrors, ...[...plans.values()].flatMap(state => state.observation.errors)]; },
    registerPlan(input) {
      assert(input.documentId && input.threadId, 'Fixture plan requires actual document and thread IDs');
      assert(Number.isSafeInteger(input.formalVersionIdx) && input.formalVersionIdx >= 0, 'Fixture plan requires a formal version');
      assert(!plans.has(input.threadId), 'Fixture thread already has a plan');
      assert.equal(input.expectedBefore.scene.schemaVersion, 4, 'Fixture only accepts v4 scenes');
      assert(hexDigest.test(input.expectedBefore.workingCopyDigest), 'Fixture requires the expected Host working-copy digest');
      assert.equal(input.actions.length, 1, 'Fixture accepts one action per round');
      const plan = copy(input), action = plan.actions[0];
      assert(action.kind === 'read-only' || action.kind === 'template', 'Unknown fixture action');
      if (action.kind === 'template') {
        assert(['replace-page', 'insert-pages'].includes(action.mode), 'Unknown fixture template mode');
        assert(plan.expectedBefore.scene.pages[action.targetPageId], 'Fixture template target must exist in the committed scene');
        assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(action.idPrefix), 'Fixture template ID prefix is invalid');
        assert(action.pageIndex === undefined || (Number.isSafeInteger(action.pageIndex) && action.pageIndex >= 0), 'Fixture template page index is invalid');
        assert(action.sizePolicy === undefined || action.mode === 'replace-page', 'Insertion cannot specify a size policy');
      }
      const replyText = plan.replyText ?? `本地确定性模型 fixture 已读取正式版本 v${plan.formalVersionIdx}，并收到真实 SDK 工具的读取与检查结果；本次不代表外部模型验收。`;
      const observation: M6AgentModelObservation = { kind: 'explicit-local-model-fixture', documentId: plan.documentId, threadId: plan.threadId,
        formalVersionIdx: plan.formalVersionIdx, model: M6_AGENT_FIXTURE_MODEL, modelCalls: 0, completed: false,
        toolSchemas: {}, calls: [], reads: [], checks: [], replyText, errors: [] };
      plans.set(plan.threadId, { plan, observation, steps: makeSteps(plan, replyText), issued: 0, busy: false });
    },
    observations(documentId) {
      return [...plans.values()].filter(state => !documentId || state.plan.documentId === documentId).map(state => copy(state.observation));
    },
    assertComplete(threadId) {
      same(unmatchedErrors, [], 'Fixture received unexpected or unregistered model requests');
      const state = plans.get(threadId); assert(state, 'Fixture plan does not exist');
      same(state.observation.errors, [], 'Fixture round has validation failures');
      assert(state.observation.completed, 'Fixture model round has not completed');
      assert.equal(state.observation.calls.length, state.steps.length, 'Fixture has unverified actual tool results');
      assert.equal(state.observation.modelCalls, state.steps.length + 1, 'Fixture model request count differs from its declared script');
      same(state.observation.reads, state.observation.calls.filter(call => call.name === 'read_document').map(call => call.result), 'Fixture read evidence differs from the actual tool call results');
      same(state.observation.checks, state.observation.calls.filter(call => call.name === 'check_document').map(call => call.result), 'Fixture check evidence differs from the actual tool call results');
      return copy(state.observation);
    },
    async close() {
      if (!server.listening) return;
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      // Teardown follows stack disposal; unfinished request bodies must not keep
      // this explicitly owned fixture alive after a failed integration run.
      server.closeAllConnections();
      await closed;
    },
  };
}
