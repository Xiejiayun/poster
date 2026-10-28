import { POSTER_TEMPLATES } from '@unidocs/doctype-poster';

export const TEMPLATE_CATEGORIES: readonly string[] = [...new Set(POSTER_TEMPLATES.map(template => template.category))];

/** Page count is a format filter; a set also keeps its original style category. */
export function filterTemplates(query: string, category: string) {
  const search = query.toLocaleLowerCase();
  return POSTER_TEMPLATES.filter(template => {
    const matchesSearch = `${template.name} ${template.category} ${template.description}`.toLocaleLowerCase().includes(search);
    const matchesCategory = category === '多页套装'
      ? 'pageCount' in template && template.pageCount > 1
      : category === '全部' || !TEMPLATE_CATEGORIES.includes(category) || template.category === category;
    return matchesSearch && matchesCategory;
  });
}
