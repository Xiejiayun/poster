import type { AgentDocumentKind } from '@unidocs/agent-operator-core';
import type { DocumentAgent, DocumentType, DocumentTypeContext, JsonValue, SValue } from '@unidocs/protocol';
import { POSTER_CONTRACT_IDX, POSTER_ELEMENTS, posterOperationSchemaForVersion, readPosterLocation } from './contract.js';
import { clonePoster, effectivePageSize, initialPosterSnapshot, posterLimitsForVersion, posterOperationLimitForVersion, sameAssetMetadata, toDraftScene, type LocalAssetBytes, type PosterDraftScene, type PosterSchemaVersion, type PosterSnapshot } from './model.js';
import { exportNativePoster, hydratePosterSnapshot, importNativePoster, materializePosterSnapshot, POSTER_NATIVE_CONTENT_TYPE, type ResourceAdmissionOptions } from './native.js';
import { migratePosterScene } from './migrations.js';
import { sameResourceMetadata } from './resources.js';
import { applyOperations, pageElementIds, pageIdOf, type PosterOperation } from './operations.js';
import { instantiateTemplate, POSTER_TEMPLATES } from './template.js';
import { assertPosterSnapshot, checkPosterDocument } from './validation.js';
import { assertPosterSnapshotFitsHost } from './snapshot-budget.js';
import { applyLibraryTemplatePages, createTemplateIdFactory, type TemplateApplication } from './template-application.js';
import { bindTemplatePhoto, TEMPLATE_PHOTOS, type LoadedPhotoResource } from './template-assets.js';
import { workingCopyIdentity } from './working-copy-identity.js';
import { agentCheckBasisDigest, POSTER_AGENT_CHECK_POLICY, POSTER_AGENT_CHECK_SCOPE, type AgentTextCheck } from './agent-check.js';

export type PosterQuery = { kind: 'read_document' | 'get_templates' | 'check_document' | 'snapshot' };
export type PosterAgentOperation = { kind: 'apply_operations'; operations: PosterOperation[] }
  | { kind: 'instantiate_template'; templateId: string; idPrefix: string; replace: boolean }
  | { kind: 'apply_template_pages'; templateId: string; templateVersion: string; targetPageId: string; application: TemplateApplication; idPrefix: string };
export interface PosterAgentServices {
  loadPhoto?: (id: string) => Promise<LoadedPhotoResource>;
  checkV4Text?: (scene: PosterDraftScene, bytes: LocalAssetBytes) => Promise<AgentTextCheck>;
}
function snapshotValue(doc: PosterSnapshot): SValue { assertPosterSnapshotFitsHost(doc); return doc as unknown as SValue; }
function json(value: unknown): JsonValue { return JSON.parse(JSON.stringify(value)) as JsonValue; }
function pageDirectory(doc: PosterSnapshot) {
  return doc.pageOrder.map((pageId, index) => {
    const ids = pageElementIds(doc, pageId);
    const fragments = ids.flatMap(id => {
      const element = doc.elements[id]!;
      return element.type === 'text' && element.text.trim() ? [element.text.replace(/\s+/g, ' ').trim()] : [];
    }).slice(0, 3);
    // The directory is an orientation aid; document below retains the full text.
    // Bound by code points so truncation cannot split a surrogate pair.
    const sample = Array.from(fragments.join(' · '));
    return { pageNumber: index + 1, pageId, name: doc.pages[pageId]!.name, size: effectivePageSize(doc, pageId), elementCount: ids.length,
      textSample: sample.length > 160 ? sample.slice(0, 159).join('') + '…' : sample.join('') };
  });
}
export function decodePosterSnapshot(value: unknown): PosterSnapshot { assertPosterSnapshot(value); return clonePoster(value); }
export function createPosterDocumentType(context: DocumentTypeContext, initialVersion: PosterSchemaVersion = 4, admission: ResourceAdmissionOptions = {}, services: PosterAgentServices = {}): DocumentType<PosterSnapshot, PosterQuery, PosterAgentOperation> {
  posterLimitsForVersion(initialVersion);
  function assertBound(doc: unknown): asserts doc is PosterSnapshot {
    assertPosterSnapshot(doc);
    if (doc.schemaVersion !== initialVersion) throw new Error('海报版本与已注册文档类型不一致');
  }
  async function hydrate(doc: PosterSnapshot) {
    return hydratePosterSnapshot(doc, async ({ blob, kind, metadata }) => {
      const file = await context.openSBlob(blob), maximum = kind === 'font' ? posterLimitsForVersion(4).fontSourceBytes : posterLimitsForVersion(doc.schemaVersion).assetBytes;
      if (file.size !== metadata.byteLength || file.size > maximum || file.contentType !== metadata.mediaType) throw new Error('素材长度或格式不匹配，或超过字节预算');
      return file.readBytes({ offset: 0, length: file.size });
    }, admission);
  }
  async function prepareTemplate(templateId: string, idPrefix: string, version: PosterSchemaVersion) {
    const scene = instantiateTemplate(templateId, { targetVersion: version, idFactory: createTemplateIdFactory(idPrefix) });
    const binding = TEMPLATE_PHOTOS[templateId];
    if (!binding) return { scene, assets: {} as LocalAssetBytes };
    if (!services.loadPhoto) throw new Error('内置摄影素材服务尚未就绪，不能应用此模板');
    return bindTemplatePhoto(scene, binding, await services.loadPhoto(binding.resource));
  }
  const materialize = (scene: PosterDraftScene, bytes: LocalAssetBytes) => materializePosterSnapshot(scene, bytes, (data, contentType) => context.makeSBlob({ data, contentType }), admission);
  return {
    async init() { return initialPosterSnapshot(initialVersion); },
    async query(query, doc) {
      assertBound(doc);
      if (query.kind === 'snapshot') return snapshotValue(doc);
      if (query.kind === 'get_templates') return json(POSTER_TEMPLATES.map(template => ({ ...template, pageCount: 'pageCount' in template ? template.pageCount : 1 })));
      if (query.kind !== 'read_document' && query.kind !== 'check_document') throw new Error('未知查询');
      // Capture before the first await: this report belongs to these actual bytes,
      // not a mutable caller object or the SDK's round-local edit counter.
      const captured = clonePoster(doc), { scene, assets } = await hydrate(captured), identity = workingCopyIdentity(scene, assets);
      if (query.kind === 'check_document') {
        const layout = scene.schemaVersion === 4 && services.checkV4Text ? await services.checkV4Text(clonePoster(scene), Object.fromEntries(Object.entries(assets).map(([id, bytes]) => [id, bytes.slice()]))) : null;
        const capability = scene.schemaVersion === 4 ? layout ? 'structure+deterministic-text-layout' : 'structure-only' : 'structure-estimate';
        const basis = { workingCopyDigest: identity.digest, capability, complete: scene.schemaVersion !== 4 || !!layout, engineVersion: layout?.engineVersion ?? null, fontDigests: layout?.fontDigests ?? [] };
        return json({ source: 'agent_working_copy', ...basis, identity, checkPolicy: POSTER_AGENT_CHECK_POLICY, scope: POSTER_AGENT_CHECK_SCOPE,
          checkBasisDigest: agentCheckBasisDigest(basis), layoutInputs: layout?.layoutInputs ?? [], findings: [...checkPosterDocument(scene), ...(layout?.findings ?? [])],
          ...(!basis.complete ? { unsupported: 'deterministic-text-layout' } : {}),
          precision: scene.schemaVersion === 4 ? layout
            ? '结构与共享引擎的确定性字体排版检查已完成，含可见文字的缺字、溢出与弧文诊断；未检查最终像素、描边阴影或导出结果。'
            : '尚未执行 v4 字体排版、缺字或文字溢出检查：文字检查服务不可用，检查未完成。结构检查不代表视觉验收通过。'
            : '结构检查包括占位和可见元素的几何边界（不含描边、阴影与实际字形）；文本容量含换行和自动折行估计。精确溢出与缺字检查需在浏览器预览，无告警不代表视觉验收通过。' });
      }
      return json({
        source: { kind: 'agent_working_copy', base: 'latest_formal_snapshot_at_round_start', includesCurrentRoundEdits: true, includesBrowserDrafts: false },
        workingCopyDigest: identity.digest, identity,
        pageCount: captured.pageOrder.length, pageDirectory: pageDirectory(captured), defaultPageSize: { ...captured.pageSize },
        limits: { ...posterLimitsForVersion(captured.schemaVersion), operations: posterOperationLimitForVersion(captured.schemaVersion) },
        document: scene,
        guidance: '修改只影响明确指定的元素。日期、地点等缺失信息保留占位，不编造。锁定元素不可修改。页码从1开始，按pageDirectory和document.pageOrder确定，不按页面名称或对象键顺序猜测。本轮工作副本来自正式版本，包含本轮工具编辑，不包含浏览器尚未提交的本地草稿。',
      });
    },
    async apply(operations, doc) {
      assertBound(doc); let result = clonePoster(doc);
      // This bounds network-level intents, separately from each document edit batch.
      if (!Array.isArray(operations) || operations.length > 100) throw new Error('Agent 意图数量超限');
      for (const operation of operations) {
        if (operation.kind === 'instantiate_template') {
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(operation.idPrefix) || typeof operation.replace !== 'boolean') throw new Error('模板 ID 前缀或替换标记无效');
          if (Object.values(result.elements).some(e => e.locked)) throw new Error('模板替换不能删除已锁定元素');
          if (Object.keys(result.elements).length && !operation.replace) throw new Error('非空海报需明确 replace=true');
          const { scene, assets } = await prepareTemplate(operation.templateId, operation.idPrefix, result.schemaVersion);
          const previousIds = new Set([...Object.keys(result.pages), ...Object.keys(result.elements)]);
          if ([...Object.keys(scene.pages), ...Object.keys(scene.elements)].some(id => previousIds.has(id))) throw new Error('替换模板必须使用全新 idPrefix，不能复用旧页面或元素 ID');
          result = await materialize(scene, assets);
        } else if (operation.kind === 'apply_template_pages') {
          const template = POSTER_TEMPLATES.find(candidate => candidate.id === operation.templateId);
          if (!template || template.version !== operation.templateVersion) throw new Error('模板 ID 或确切版本不匹配，请重新读取模板目录');
          validateTemplateApplication(operation.application);
          createTemplateIdFactory(operation.idPrefix);
          if (!result.pages[operation.targetPageId]) throw new Error('目标页面不存在');
          const target = await hydrate(result), source = await prepareTemplate(template.id, operation.idPrefix, result.schemaVersion);
          const applied = applyLibraryTemplatePages(target.scene, operation.targetPageId, source.scene, source.assets, target.assets, operation.application, undefined, operation.idPrefix);
          if (applied.needsTextLayoutReview) throw new Error('旧版模板迁入 v4 必须先审查文字布局预览');
          result = await materialize(applied.scene, { ...target.assets, ...applied.bytes });
        } else if (operation.kind === 'apply_operations') {
          if (!Array.isArray(operation.operations)) throw new Error('操作列表无效');
          for (const op of operation.operations) {
            if (op.type === 'setLocked' && op.locked === false) throw new Error('Agent 不解除锁定，请手动解锁');
            if (op.type === 'replaceImage') {
              const existing = result.assets[op.assetId];
              if (!existing || !sameAssetMetadata(existing, op.asset)) throw new Error('Agent 仅可引用文档中现有素材');
            }
          }
          const scene = applyOperations(toDraftScene(result), operation.operations);
          const assets = Object.fromEntries(Object.keys(scene.assets).map(id => [id, result.assets[id]!]));
          if (scene.schemaVersion === 4) {
            if (result.schemaVersion !== 4) throw new Error('Agent 不能隐式迁移文档版本');
            const previousSources = result.fontSources;
            const fontSources = Object.fromEntries(Object.entries(scene.fontSources).map(([id, metadata]) => {
              const previous = previousSources[id];
              if (!previous || !sameResourceMetadata({ kind: 'font', id, metadata }, { kind: 'font', id, metadata: previous })) throw new Error('Agent 仅可引用文档中现有字体源');
              return [id, { ...metadata, blob: previous.blob }];
            }));
            result = { ...scene, assets, fontSources };
          } else result = { ...scene, assets };
        } else throw new Error('未知 Agent 操作');
        assertBound(result); assertPosterSnapshotFitsHost(result);
      }
      return result;
    },
    formats: { poster: {
      mediaTypes: [POSTER_NATIVE_CONTENT_TYPE], extensions: ['poster'],
      async load(bytes) {
        const imported = await importNativePoster(bytes, admission);
        if (initialVersion === 4 && imported.scene.schemaVersion < 4) throw new Error('旧版海报迁入 v4 必须先在编辑器审查文字布局预览，再明确应用。');
        const scene = migratePosterScene(imported.scene, initialVersion);
        const result = await materializePosterSnapshot(scene, imported.assets, (data, contentType) => context.makeSBlob({ data, contentType }), admission);
        assertBound(result); return result;
      },
      async save(doc) {
        assertBound(doc);
        const { scene, assets } = await hydrate(doc);
        return exportNativePoster(scene, assets, admission);
      },
    } },
    defaultFormat: 'poster', contentType: POSTER_NATIVE_CONTENT_TYPE,
  };
}
const emptySchema = { type: 'object', additionalProperties: false, properties: {} };
function validateTemplateApplication(value: unknown): asserts value is TemplateApplication {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('模板应用参数无效');
  const application = value as Record<string, unknown>;
  if (!['replace-page', 'insert-pages'].includes(application.mode as string) || Object.keys(application).some(key => !['mode', 'pageIndex', 'sizePolicy'].includes(key))
    || ('pageIndex' in application && (!Number.isInteger(application.pageIndex) || (application.pageIndex as number) < 0))
    || ('sizePolicy' in application && (application.mode !== 'replace-page' || !['adopt-source', 'fit-current'].includes(application.sizePolicy as string)))) throw new Error('模板应用参数无效');
}
export function createPosterAgent(version: PosterSchemaVersion = 4): DocumentAgent<PosterQuery, PosterAgentOperation> {
  const operationsSchema = { type: 'object', additionalProperties: false, required: ['operations'], properties: { operations: { type: 'array', minItems: 1, maxItems: posterOperationLimitForVersion(version), items: posterOperationSchemaForVersion(version) } } };
  return {
  instructions: `你编辑最多20页、sRGB、独立元素组成的海报。${version >= 3 ? '每页有独立尺寸，pageDirectory.size 是实际画板；defaultPageSize 仅用于新建页面。' : '此历史版本所有页面共用 document.pageSize；独立页尺寸需要显式迁入 v3 文档。'}先 read_document 读取本轮工作副本；它起于本轮开始时的最新正式版本，后续查询包含本轮编辑，不包含浏览器本地草稿。正式版本号以本轮上下文为准，工具返回的工作副本version不是正式版本号。按pageDirectory中从1开始的pageNumber解析用户的“第几页”，其顺序与document.pageOrder一致；页面名称可以相同，不能按名称、对象键顺序或页面ID中的数字推断页码。元素批注中的pageId和elementIds用于定位，不能假定用户当前看的就是第一页；整篇批注也不携带当前活动页。用户要求修改的既有页面或元素不存在、或目标不明确时，不修改其他页面作为替代；说明实际读到的页数和本轮未修改，请用户明确目标。明确要求新增页面或元素时，按请求新增。若用户说浏览器中有更多页面，说明可能尚未保存，请保存版本后在此追加回复再运行Agent，不声称本轮已完成该修改。按用户意图局部修改，优先沿用目标页现有字号、字体、颜色和布局，只改标题时仅调用 update_text。禁止解除锁定、编造日期价格地点或把整页替换成位图。get_templates 后可用确切模板版本和 apply_template_pages 按目标页应用或插入模板，图片只能来自固定内置素材目录；instantiate_template替换整个文档的全部页面，不用于单页局部编辑，只有用户明确要求替换整个文档才设置replace=true。复制页面须提供全新页面ID和完整的elementIdMap，以便重试保持确定性。每次操作后 check_document；旧版文本容量只是估计，v4 以返回的 capability 和 complete 判断共享引擎文字检查是否完成，服务不可用时不能声称检查通过。检查绑定实际内容与资源字节的 workingCopyDigest 和 checkBasisDigest，后续编辑或换版后须重新检查。不声称看到最终像素或执行过导出。提交竞争由 SDK 重新读取并重新执行意图，不能把旧快照换基版号重提。`,
  tools: [
    ...(['read_document', 'get_templates', 'check_document'] as const).map(kind => ({ kind: 'query' as const, name: kind, description: kind === 'read_document' ? '读取海报页数、有序页面目录、全部元素、素材元数据及实际字节的工作副本摘要。修改前调用；不含浏览器未提交的本地草稿。' : kind === 'get_templates' ? '列出内置模板、页数和确切版本。' : version === 4 ? '检查可见元素的占位、几何边界和共享引擎确定性文字布局，返回页面/元素及 UTF-16 范围、内容与资源摘要、引擎和字体依据。须确认 complete=true；不检查最终像素或导出，无告警不代表视觉验收通过。' : '检查可见元素的占位、几何边界和文本容量估计，返回页面与元素定位；不进行浏览器精确排版，无告警不代表视觉验收通过。', inputSchema: emptySchema, toQuery: () => ({ kind }) })),
    { kind: 'op', name: 'update_text', description: '仅修改指定文本元素，保留其他内容和布局。', inputSchema: { type: 'object', additionalProperties: false, required: ['elementId', 'text'], properties: { elementId: { type: 'string', minLength: 1, maxLength: 128 }, text: { type: 'string', maxLength: 10000 } } },
      toOps(args) { if (typeof args.elementId !== 'string' || typeof args.text !== 'string') throw new Error('文本参数无效'); return [{ kind: 'apply_operations', operations: [{ type: 'updateText', elementId: args.elementId, text: args.text }] }]; } },
    { kind: 'op', name: 'apply_operations', description: version === 4
      ? '原子应用结构化编辑。富文本范围使用 UTF-16 偏移且必须落在 grapheme 边界；用 setTextRangeStyle 设置局部样式，setTextStyle 设置整框样式，setTextParagraph/setTextFlow 设置段落与弧文。用 setPathGeometry 修改 polyline 或 bezier 几何，坐标位于元素局部坐标系；用 updateStyle 调整描边、填充、渐变及混合模式。文字 outline/background 可设为 null 清除。不可解除锁定；图片仅可复用文档现有资源，字体使用内置或文档已注册字体。字体准入和导出检查需通过相应资源入口。'
      : '原子应用结构化编辑，包括文字描边与高亮背景、图片蒙版及可编辑路径。文字 outline/background 可设为 null 清除。路径 points 是元素局部坐标系中的成对 x/y 数值；用 updateStyle 调整描边、填充和闭合状态。锁定规则和素材预算与手动编辑一致；不可解除锁定，仅可复用文档现有图片。', inputSchema: operationsSchema,
      toOps(args) { if (!Array.isArray(args.operations)) throw new Error('操作列表无效'); return [{ kind: 'apply_operations', operations: args.operations as unknown as PosterOperation[] }]; } },
    { kind: 'op', name: 'apply_template_pages', description: '将目录中确切版本的模板应用到指定页面。replace-page 只替换目标页并保留其 ID；insert-pages 在目标页后插入整套，提供从 0 开始的 pageIndex 则只插入该模板页。图片来自固定内置素材，保留独立可编辑元素。', inputSchema: {
      type: 'object', additionalProperties: false, required: ['templateId', 'templateVersion', 'targetPageId', 'application', 'idPrefix'], properties: {
        templateId: { enum: POSTER_TEMPLATES.map(template => template.id) }, templateVersion: { type: 'string', minLength: 1, maxLength: 32 },
        targetPageId: { type: 'string', minLength: 1, maxLength: 128 }, idPrefix: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$' },
        application: { anyOf: [
          { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { const: 'replace-page' }, pageIndex: { type: 'integer', minimum: 0, maximum: 19 }, sizePolicy: { enum: ['adopt-source', 'fit-current'] } } },
          { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { const: 'insert-pages' }, pageIndex: { type: 'integer', minimum: 0, maximum: 19 } } },
        ] },
      },
    }, toOps(args) {
      if (typeof args.templateId !== 'string' || typeof args.templateVersion !== 'string' || typeof args.targetPageId !== 'string' || typeof args.idPrefix !== 'string') throw new Error('模板参数无效');
      validateTemplateApplication(args.application); createTemplateIdFactory(args.idPrefix);
      return [{ kind: 'apply_template_pages', templateId: args.templateId, templateVersion: args.templateVersion, targetPageId: args.targetPageId, application: clonePoster(args.application), idPrefix: args.idPrefix }];
    } },
    { kind: 'op', name: 'instantiate_template', description: '以内置模板替换整个文档（全部页面），创建全新可编辑元素并保留未提供内容的占位。不是单页替换工具；非空文档须用户明确要求替换整个文档。', inputSchema: { type: 'object', additionalProperties: false, required: ['templateId', 'idPrefix', 'replace'], properties: { templateId: { enum: POSTER_TEMPLATES.map(template => template.id) }, idPrefix: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$' }, replace: { type: 'boolean' } } },
      toOps(args) { if (typeof args.templateId !== 'string' || typeof args.idPrefix !== 'string' || typeof args.replace !== 'boolean') throw new Error('模板参数无效'); return [{ kind: 'instantiate_template', templateId: args.templateId, idPrefix: args.idPrefix, replace: args.replace }]; } },
  ],
};
}
export const posterAgent = createPosterAgent(4);
export function createPosterAgentKind(context: DocumentTypeContext, version: PosterSchemaVersion = 4, admission: ResourceAdmissionOptions = {}, services: PosterAgentServices = {}): AgentDocumentKind<PosterSnapshot, PosterQuery, PosterAgentOperation> {
  posterLimitsForVersion(version);
  function bound(doc: unknown): PosterSnapshot {
    const result = decodePosterSnapshot(doc);
    if (result.schemaVersion !== version) throw new Error('海报版本与已注册文档类型不一致');
    return result;
  }
  return {
    documentType: createPosterDocumentType(context, version, admission, services), agent: createPosterAgent(version), maxIterations: 12,
    decodeSnapshot: bound, encodeSnapshot: doc => snapshotValue(bound(doc)),
    describeLocation(location) { const p = readPosterLocation(location); return p ? `海报页面 ${p.pageId}；元素：${p.elementIds.join('、')}` : null; },
    locateResult(before, after, documentContractIdx = POSTER_CONTRACT_IDX) {
      bound(before); bound(after);
      const elementIds = Object.entries(after.elements).filter(([id, value]) => JSON.stringify(before.elements[id]) !== JSON.stringify(value)).map(([id]) => id).slice(0, 128);
      return after.pageOrder.flatMap(pageId => { const onPage = elementIds.filter(id => pageIdOf(after, id) === pageId); return onPage.length ? [{ documentContractIdx, locationType: POSTER_ELEMENTS, payload: { pageId, elementIds: onPage } }] : []; });
    },
  };
}
