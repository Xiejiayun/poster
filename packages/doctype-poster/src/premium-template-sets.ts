import { finishPremiumSetV4 } from './premium-set-layout.js';
import type { PosterDraftScene as AnyPosterDraftScene, PosterSchemaVersion as AnyPosterSchemaVersion, PosterDraftSceneV4 } from './model.js';
import { type PosterSchemaVersion, type PosterDraftScene } from './model-v3.js';
import { instantiateEditorialSet } from './premium-editorial-set.js';
import { instantiateCoffeeSet } from './premium-coffee-set.js';
import { instantiateExhibitionSet } from './premium-exhibition-set.js';

/** The original single-page covers remain available alongside their complete sets. */
export const PREMIUM_TEMPLATE_SETS = [
  { id: 'atelier-editorial-set', version: '1', name: '日常之间 · 六页杂志', category: '质感精选', description: '六页摄影杂志套装 · 封面、卷首语、摄影专题、日常观察、生活清单与封底', width: 1200, height: 1600, background: '#E9E2D4', accent: '#344439', pageCount: 6 },
  { id: 'slow-coffee-set', version: '1', name: '慢慢风味 · 六页品牌册', category: '质感精选', description: '六页咖啡品牌套装 · 主视觉、品牌故事、器物介绍、手冲指南、菜单与相聚邀请', width: 1200, height: 1600, background: '#F8CB64', accent: '#472719', pageCount: 6 },
  { id: 'cyanotype-exhibition-set', version: '1', name: '万物有形 · 六页展览手册', category: '质感精选', description: '六页概念展览套装 · 主视觉、展览前言、作品赏析、蓝晒笔记、观看路线与参观指南', width: 1200, height: 1600, background: '#F2F0E7', accent: '#213F53', pageCount: 6 },
] as const;

function instantiatePremiumTemplateSetLegacy(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion = 3): PosterDraftScene {
  const template = PREMIUM_TEMPLATE_SETS.find(value => value.id === templateId);
  if (!template) throw new Error('未知质感多页模板');
  const scene = template.id === 'atelier-editorial-set' ? instantiateEditorialSet(makeId, targetVersion)
    : template.id === 'slow-coffee-set' ? instantiateCoffeeSet(makeId, targetVersion) : instantiateExhibitionSet(makeId, targetVersion);
  scene.pages[scene.pageOrder[0]!]!.name = template.name;
  return scene;
}

export function instantiatePremiumTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: PosterSchemaVersion): PosterDraftScene;
export function instantiatePremiumTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion?: 4): PosterDraftSceneV4;
export function instantiatePremiumTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion): AnyPosterDraftScene;
export function instantiatePremiumTemplateSet(templateId: string, makeId: (prefix: string) => string, targetVersion: AnyPosterSchemaVersion = 4): AnyPosterDraftScene {
  return targetVersion === 4 ? finishPremiumSetV4(instantiatePremiumTemplateSetLegacy(templateId, makeId, 3)) : instantiatePremiumTemplateSetLegacy(templateId, makeId, targetVersion);
}
