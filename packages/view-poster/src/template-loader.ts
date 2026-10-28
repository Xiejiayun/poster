import { instantiateTemplate } from '@unidocs/doctype-poster';
import { applyLibraryTemplatePages, type TemplateApplication } from './editor-actions.js';
import { materializePhotoTemplate } from './photo-library.js';
import type { PosterSession } from './session.js';
export type { TemplateApplication } from './editor-actions.js';

export async function prepareTemplate(templateId: string, version: 1 | 2 = 2) {
  return materializePhotoTemplate(instantiateTemplate(templateId, version), templateId);
}

/** Loading a bundled photograph must never overwrite edits made while it was loading. */
export async function applyLoadedTemplate(session: Pick<PosterSession, 'scene' | 'bytes' | 'pendingInput' | 'replace'>, pageId: string, templateId: string, application: TemplateApplication = { mode: 'replace-page' }): Promise<string> {
  if (session.pendingInput) throw new Error('请先完成文字输入，再应用模板');
  const before = session.scene;
  if (!before.pages[pageId]) throw new Error('页面不存在');
  const prepared = await prepareTemplate(templateId, before.schemaVersion);
  if (session.scene !== before || session.pendingInput) throw new Error('载入期间设计已发生变化，请重新应用模板');
  const result = applyLibraryTemplatePages(before, pageId, prepared.scene, prepared.assets, session.bytes, application);
  session.replace(result.scene, result.bytes);
  return result.pageId;
}
