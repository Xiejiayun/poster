import { instantiateTemplate, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { applyLibraryTemplatePages, type TemplateApplication } from './editor-actions.js';
import { materializePhotoTemplate } from './photo-library.js';
import type { PosterSession } from './session.js';
export type { TemplateApplication } from './editor-actions.js';

export async function prepareTemplate(templateId: string, version: PosterSchemaVersion = 4) {
  return materializePhotoTemplate(instantiateTemplate(templateId, version), templateId);
}

/** Loading a bundled photograph must never overwrite edits made while it was loading. */
export async function applyLoadedTemplate(session: Pick<PosterSession, 'captureScenePreview' | 'isScenePreviewCurrent' | 'releaseScenePreview' | 'pendingInput' | 'replace'> & Partial<Pick<PosterSession, 'applyResourceScenePreview'>>, pageId: string, templateId: string, application: TemplateApplication = { mode: 'replace-page' }): Promise<string> {
  if (session.pendingInput) throw new Error('请先完成文字输入，再应用模板');
  const preview = session.captureScenePreview();
  try {
    if (!preview.scene.pages[pageId]) throw new Error('页面不存在');
    const prepared = await prepareTemplate(templateId, preview.scene.schemaVersion);
    const result = applyLibraryTemplatePages(preview.scene, pageId, prepared.scene, prepared.assets, preview.bytes, application, preview.resources);
    if (!session.isScenePreviewCurrent(preview.basis)) throw new Error('载入期间设计已发生变化，请重新应用模板');
    if (result.needsTextLayoutReview) throw new Error('旧版模板迁入 v4 需要先审查文字布局预览。');
    if (preview.scene.schemaVersion === 4) {
      if (!session.applyResourceScenePreview) throw new Error('模板资源准入服务尚未就绪。');
      await session.applyResourceScenePreview(preview.basis, result.scene, result.bytes);
    } else session.replace(result.scene, result.bytes);
    return result.pageId;
  } finally { session.releaseScenePreview(preview.basis); }
}
