import { describe, expect, it } from 'vitest';
import { instantiateTemplate, POSTER_TEMPLATES } from '../../packages/doctype-poster/src/index.js';
import { filterTemplates, TEMPLATE_CATEGORIES } from '../../packages/view-poster/src/template-catalog.js';

const ids = (query: string, category: string) => filterTemplates(query, category).map(template => template.id);

describe('Template catalog filters', () => {
  it('shows all six actual multi-page designs and excludes single-page covers', () => {
    const actualSets = POSTER_TEMPLATES.filter(template => instantiateTemplate(template.id).pageOrder.length > 1);
    expect(actualSets).toHaveLength(6);
    expect(ids('', '多页套装')).toEqual(actualSets.map(template => template.id));
    expect(ids('', '多页套装')).toEqual([
      'atelier-editorial-set', 'slow-coffee-set', 'cyanotype-exhibition-set',
      'autumn-event-kit', 'studio-brand-kit', 'idea-presentation',
    ]);
  });

  it('keeps the premium sets and single-page covers discoverable by their style category', () => {
    expect(ids('', '质感精选')).toEqual([
      'atelier-editorial', 'slow-coffee-campaign', 'cyanotype-exhibition',
      'atelier-editorial-set', 'slow-coffee-set', 'cyanotype-exhibition-set',
    ]);
    expect(ids('', '摄影海报')).toEqual(['october-editorial', 'october-stillness', 'october-journal']);
    expect(filterTemplates('', '全部')).toEqual(POSTER_TEMPLATES);
  });

  it('combines search with the multi-page filter without admitting matching single-page templates', () => {
    expect(ids('慢慢风味', '多页套装')).toEqual(['slow-coffee-set']);
    expect(ids('参观指南', '多页套装')).toEqual(['cyanotype-exhibition-set']);
    expect(ids('质感精选', '多页套装')).toEqual(['atelier-editorial-set', 'slow-coffee-set', 'cyanotype-exhibition-set']);
    expect(ids('不存在的模板', '多页套装')).toEqual([]);
    expect(ids('慢慢风味', '质感精选')).toEqual(['slow-coffee-campaign', 'slow-coffee-set']);
  });

  it('keeps search active when a category from another resource panel is not applicable', () => {
    expect(ids('万物有形', '手绘装饰')).toEqual(ids('万物有形', '全部'));
    expect(ids('万物有形', '手绘装饰')).toEqual(['cyanotype-exhibition', 'cyanotype-exhibition-set']);
  });

  it('does not expose retired designs or categories with no remaining designs', () => {
    for (const query of ['秋日创意市集', '夏日音乐现场', '新品发布', '今日咖啡菜单', '寻找新的伙伴', '动起来就是现在']) {
      expect(ids(query, '全部')).toEqual([]);
    }
    expect(TEMPLATE_CATEGORIES).toEqual([
      '质感精选', '多页套装', '摄影海报', '活动海报', '编辑排版', '邀请海报', '复古海报', '手作拼贴', '公益海报',
    ]);
    expect(ids('秋日市集', '多页套装')).toEqual(['autumn-event-kit']);
    expect(ids('', '活动海报')).toEqual(['modern-art-exhibit']);
    // An obsolete stored category follows the existing fallback while still applying the search.
    expect(ids('万物有形', '营销推广')).toEqual(['cyanotype-exhibition', 'cyanotype-exhibition-set']);
  });
});
