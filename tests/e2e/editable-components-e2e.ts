import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FrameLocator, Page } from 'playwright';
import {
  effectivePageSize, exportNativePoster, importNativePoster, initialPosterScene, pathBounds, worldTransform,
  type Paint, type PosterElement, type PosterSnapshot, type TextElementV4 as TextElement, type Transform,
} from '@unidocs/doctype-poster';
import { createLibraryComponent } from '../../packages/view-poster/src/component-library.ts';

export interface EditableComponentsE2eContext {
  page: Page;
  editor: FrameLocator;
  save(): Promise<void>;
  snapshot(): Promise<PosterSnapshot>;
  download(format: 'png' | 'jpeg' | 'poster' | 'svg' | 'pdf', name?: string): Promise<{ bytes: Buffer; path: string }>;
  selectLayer(id: string): Promise<void>;
  output: string;
  check(name: string, work: () => Promise<void>): Promise<void>;
  reload(): Promise<void>;
}

type Point = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };
const normalized = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const point = (matrix: Transform, x: number, y: number): Point => ({ x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] });
const corners = (box: Box) => [
  { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
  { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height },
];
const enclose = (points: Point[]): Box => {
  const xs = points.map(p => p.x), ys = points.map(p => p.y), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};
function near(actual: number, expected: number, label: string, tolerance = 1e-5) {
  assert(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${label}: expected ${expected}, got ${actual}`);
}
function sameMatrix(actual: Transform, expected: Transform, label: string) { actual.forEach((value, index) => near(value, expected[index]!, `${label}[${index}]`)); }
function members(scene: PosterSnapshot, root: string): string[] {
  const element = scene.elements[root]; assert(element, `Missing component ${root}`);
  return [root, ...(element.type === 'group' ? element.childIds.flatMap(id => members(scene, id)) : [])];
}
function textAt(scene: PosterSnapshot, id: string): TextElement { const element = scene.elements[id]; assert(element?.type === 'text' && 'defaultStyle' in element); return element; }
function unchangedExcept(before: PosterSnapshot, after: PosterSnapshot, changed: string[]) {
  for (const [id, element] of Object.entries(before.elements)) if (!changed.includes(id)) assert.deepEqual(after.elements[id], element, `Unrelated layer ${element.name} must stay unchanged`);
}
function typography(element: TextElement) {
  return { defaultStyle: element.defaultStyle, runs: element.runs, paragraph: element.paragraph, flow: element.flow,
    outline: element.outline, background: element.background, shadow: element.shadow, text: element.text };
}
function proportionalText(before: TextElement, after: TextElement) {
  const ratio = after.defaultStyle.fontSize / before.defaultStyle.fontSize;
  near(after.width / before.width, ratio, 'Text frame width'); near(after.height / before.height, ratio, 'Text frame height');
  near(after.defaultStyle.letterSpacing, before.defaultStyle.letterSpacing * ratio, 'Letter spacing'); assert.deepEqual(after.paragraph, before.paragraph);
  assert.equal(after.text, before.text); assert.equal(after.defaultStyle.fontId, before.defaultStyle.fontId); assert.deepEqual(after.defaultStyle.fill, before.defaultStyle.fill);
  assert.equal(after.runs.length, before.runs.length);
  before.runs.forEach((run, index) => {
    const scaled = after.runs[index]; assert.deepEqual([scaled.start, scaled.end], [run.start, run.end]);
    near(scaled.style.fontSize, run.style.fontSize * ratio, `Run ${index} font size`); near(scaled.style.letterSpacing, run.style.letterSpacing * ratio, `Run ${index} letter spacing`);
    const { fontSize: _oldSize, letterSpacing: _oldSpacing, ...oldStyle } = run.style, { fontSize: _newSize, letterSpacing: _newSpacing, ...newStyle } = scaled.style;
    assert.deepEqual(newStyle, oldStyle);
  });
  if (before.outline) { assert(after.outline); near(after.outline.width, before.outline.width * ratio, 'Text outline'); assert.equal(after.outline.color, before.outline.color); }
  if (before.background) { assert(after.background); near(after.background.padding, before.background.padding * ratio, 'Text background padding'); near(after.background.cornerRadius, before.background.cornerRadius * ratio, 'Text background radius'); }
  if (before.shadow) { assert(after.shadow); for (const key of ['blur', 'offsetX', 'offsetY'] as const) near(after.shadow[key], before.shadow[key] * ratio, `Text shadow ${key}`); }
  return ratio;
}

/** The selectable frame includes the hit area, background and stroke; Transformer skips shadow. */
function localBox(scene: PosterSnapshot, id: string): Box {
  const element = scene.elements[id]; assert(element);
  const points = corners({ x: 0, y: 0, width: element.width, height: element.height });
  if (element.type === 'group') for (const child of element.childIds) points.push(...corners(localBox(scene, child)).map(p => point(scene.elements[child]!.transform, p.x, p.y)));
  else if (element.type === 'text') {
    const padding = Math.max(element.background?.padding ?? 0, (element.outline?.width ?? 0) / 2);
    points.push(...corners({ x: -padding, y: -padding, width: element.width + 2 * padding, height: element.height + 2 * padding }));
  } else if (element.type === 'path') {
    const path = 'geometry' in element ? pathBounds(element.geometry) : enclose(element.points.reduce<Point[]>((result, value, index) => { if (index % 2 === 0) result.push({ x: value, y: element.points[index + 1]! }); return result; }, []));
    const padding = element.strokeWidth / 2;
    points.push(...corners({ x: path.x - padding, y: path.y - padding, width: path.width + padding * 2, height: path.height + padding * 2 }));
  } else if (element.type === 'shape') {
    const padding = element.strokeWidth / 2;
    points.push(...corners({ x: -padding, y: -padding, width: element.width + padding * 2, height: element.height + padding * 2 }));
  }
  return enclose(points);
}

/** Runs inside the existing real Host session. The caller owns lifecycle, versions and reports. */
export async function runEditableComponentsE2e(context: EditableComponentsE2eContext): Promise<void> {
  const { page, editor, save, snapshot, download, selectLayer, output, check, reload } = context;
  const canvas = () => editor.locator('canvas').first();
  async function drawn() {
    await editor.locator('.canvas-loading').waitFor({ state: 'hidden' });
    await canvas().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await editor.locator('.canvas-error').count(), 0, 'Canvas gestures must not surface rendering errors');
  }
  async function setNumber(label: string, value: number) { const input = editor.getByLabel(label, { exact: true }); await input.fill(String(value)); await input.blur(); }
  const richDialog = () => editor.getByRole('dialog', { name: '富文本编辑', exact: true });
  async function setText(value: string) { await editor.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click(); await richDialog().getByLabel('富文本内容', { exact: true }).fill(value); await richDialog().getByRole('button', { name: '完成编辑', exact: true }).click(); }
  async function setPathFill(color: string) { await editor.getByLabel('路径填充颜色', { exact: true }).fill(color); await editor.getByRole('button', { name: '应用路径填充', exact: true }).click(); }
  async function activeSize(scene: PosterSnapshot) {
    const testId = await editor.locator('.page-tab[aria-pressed="true"]').getAttribute('data-testid');
    assert(testId && testId.startsWith('page-')); return effectivePageSize(scene, testId.slice(5));
  }
  async function selectPart(root: string, id: string) { await selectLayer(root); await editor.getByTestId(`component-part-${id}`).click(); await drawn(); }
  async function screenPoint(scene: PosterSnapshot, position: Point): Promise<Point> {
    await drawn(); const box = await editor.locator('.page-wrap').boundingBox(); assert(box);
    const size = await activeSize(scene);
    return { x: box.x + position.x * box.width / size.width, y: box.y + position.y * box.height / size.height };
  }
  async function drag(from: Point, to: Point) {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 16 }); await page.mouse.up(); await drawn();
  }
  async function handles(scene: PosterSnapshot, id: string) {
    await drawn(); const canvasBox = await editor.locator('.page-wrap').boundingBox(); assert(canvasBox); const zoom = canvasBox.width / (await activeSize(scene)).width;
    const matrix = worldTransform(scene, id), angle = Math.atan2(matrix[1], matrix[0]), c = Math.cos(angle), s = Math.sin(angle);
    const rotated = corners(localBox(scene, id)).map(p => { const world = point(matrix, p.x, p.y); return { x: world.x * c + world.y * s, y: -world.x * s + world.y * c }; });
    const box = enclose(rotated);
    return { width: box.width * zoom, height: box.height * zoom,
      at: (x: number, y: number): Point => ({ x: canvasBox.x + (box.x * c - box.y * s) * zoom + x * c - y * s, y: canvasBox.y + (box.x * s + box.y * c) * zoom + x * s + y * c }) };
  }
  async function resize(scene: PosterSnapshot, id: string, ratio: number, edge = false) {
    const box = await handles(scene, id);
    const from = box.at(box.width + 2, edge ? box.height / 2 : box.height + 2);
    const to = box.at(box.width * ratio + 2, edge ? box.height / 2 : box.height * ratio + 2);
    await page.mouse.move(from.x, from.y);
    assert.match(await editor.locator('.konvajs-content').evaluate(element => (element as HTMLElement).style.cursor), /resize$/, 'Pointer must hit an actual Transformer resize handle');
    await drag(from, to);
  }
  async function rotate(scene: PosterSnapshot, id: string, degrees: number) {
    const box = await handles(scene, id), from = box.at(box.width / 2, -48), radius = box.height / 2 + 48, angle = degrees * Math.PI / 180;
    const to = box.at(box.width / 2 + Math.sin(angle) * radius, box.height / 2 - Math.cos(angle) * radius);
    await page.mouse.move(from.x, from.y);
    assert.equal(await editor.locator('.konvajs-content').evaluate(element => (element as HTMLElement).style.cursor), 'crosshair', 'Pointer must hit the actual rotation handle');
    await drag(from, to);
  }
  async function insert(kind: 'text' | 'icon' | 'badge', id: string, at: Point): Promise<string> {
    const before = await snapshot(), source = createLibraryComponent(kind, id, 4), tab = kind === 'text' ? '文字' : kind === 'icon' ? '图标' : '标签';
    await editor.getByRole('button', { name: tab, exact: true }).click();
    const label = kind === 'text' ? '文字组合' : kind === 'icon' ? '矢量图标' : '标签组件';
    await editor.getByLabel(`搜索${label}`, { exact: true }).fill(source.pages[source.pageOrder[0]!]!.name);
    const card = editor.getByTestId(`component-${id}`); await card.scrollIntoViewIfNeeded();
    await card.locator('img.page-preview').waitFor({ timeout: 45000 });
    assert.equal(await editor.locator('.component-card').count(), 1, 'Component search must isolate the intended component');
    const box = await editor.locator('.page-wrap').boundingBox(); assert(box);
    // Native browser drag events exercise the library payload and canvas drop boundary.
    const size = await activeSize(before);
    await card.dragTo(editor.locator('.page-wrap'), { targetPosition: { x: at.x * box.width / size.width, y: at.y * box.height / size.height } });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + Object.keys(source.elements).length + 1}"]`).waitFor();
    await save(); const after = await snapshot();
    unchangedExcept(before, after, []); assert.deepEqual(after.assets, before.assets, 'Editable components must contain model layers, not flattened images');
    const added = after.pages[after.pageOrder[0]!]!.childIds.filter(root => !Object.hasOwn(before.elements, root));
    assert.equal(added.length, 1); const root = added[0]!; assert.equal(after.elements[root]!.type, 'group');
    assert.equal(members(after, root).length, Object.keys(source.elements).length + 1);
    return root;
  }

  let textRoot = '', iconRoot = '', badgeRoot = '', titleId = '', iconPath = '';
  await check('Editable components drag from three searchable libraries into native model layers', async () => {
    const blank = initialPosterScene(4); blank.pages[blank.pageOrder[0]!]!.name = '可编辑组件 · 工作坊'; blank.pages[blank.pageOrder[0]!]!.background = '#F7F3E9';
    const file = join(output, 'editable-components-blank.poster'); await writeFile(file, await exportNativePoster(blank, {}));
    await editor.getByTestId('native-upload').setInputFiles(file);
    await editor.locator('[data-testid="poster-editor"][data-element-count="0"]').waitFor(); await save();
    await editor.getByRole('button', { name: '适合页面', exact: true }).click();
    if (await editor.getByRole('button', { name: '自动吸附', exact: true }).getAttribute('aria-pressed') === 'true') await editor.getByRole('button', { name: '自动吸附', exact: true }).click();
    const blankSaved = await snapshot();
    textRoot = await insert('text', 'editorial-masthead', { x: 540, y: 315 });
    const firstComponent = await snapshot();
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), blankSaved, 'One Undo must remove the entire newly inserted component tree');
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), firstComponent, 'One Redo must restore the same IDs, grouping and editable styles');
    iconRoot = await insert('icon', 'arrow-right', { x: 795, y: 760 });
    badgeRoot = await insert('badge', 'badge-event-ticket', { x: 540, y: 1120 });
    const saved = await snapshot();
    titleId = members(saved, textRoot).find(id => saved.elements[id]!.name.startsWith('杂志主标题'))!; assert(titleId);
    iconPath = members(saved, iconRoot).find(id => saved.elements[id]!.type === 'path')!; assert(iconPath);
    assert(Object.values(saved.elements).some(element => element.type === 'text'));
    assert(Object.values(saved.elements).some(element => element.type === 'path'));
  });

  await check('A real basic-shape library drag creates one editable layer and one Undo removes it', async () => {
    const before = await snapshot();
    await editor.getByRole('button', { name: '素材', exact: true }).click();
    await editor.getByLabel('搜索素材', { exact: true }).fill('');
    const card = editor.getByRole('button', { name: '添加星形', exact: true }), box = await editor.locator('.page-wrap').boundingBox(); assert(box);
    const size = await activeSize(before);
    await card.dragTo(editor.locator('.page-wrap'), { targetPosition: { x: 150 * box.width / size.width, y: 750 * box.height / size.height } });
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + 1}"]`).waitFor(); await save();
    const inserted = await snapshot(), added = Object.keys(inserted.elements).filter(id => !before.elements[id]);
    assert.equal(added.length, 1); const shape = inserted.elements[added[0]!]!;
    assert(shape.type === 'shape' && shape.kind === 'star', 'Dragging the shape card must create an editable star');
    unchangedExcept(before, inserted, []);
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), before, 'Shape dragging must be one complete Undo step');
  });

  await check('Grouped text opens by canvas double-click and each component part edits independently', async () => {
    const before = await snapshot(), title = textAt(before, titleId);
    await selectLayer(textRoot);
    const at = await screenPoint(before, point(worldTransform(before, titleId), title.width / 2, title.height / 2));
    await page.mouse.dblclick(at.x, at.y);
    const dialog = richDialog(); await dialog.waitFor();
    await dialog.getByLabel('富文本内容', { exact: true }).fill('Slow days'); await dialog.getByRole('button', { name: '完成编辑', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await save(); const edited = await snapshot(); assert.equal(textAt(edited, titleId).text, 'Slow days'); unchangedExcept(before, edited, [titleId]);
    await selectPart(iconRoot, iconPath);
    const color = '#ba7356'; await setPathFill(color); await save();
    const recolored = await snapshot(); assert.equal((recolored.elements[iconPath] as Extract<PosterElement, { type: 'path' }>).fill, color);
    unchangedExcept(edited, recolored, [iconPath]);
    await selectLayer(badgeRoot);
    const badgeText = members(recolored, badgeRoot).find(id => recolored.elements[id]!.type === 'text')!;
    await editor.getByTestId(`component-part-${badgeText}`).click();
    assert.equal(await editor.getByLabel('图层名称', { exact: true }).inputValue(), recolored.elements[badgeText]!.name);
    for (const [name, content] of [['票券活动名称', '慢生活手作坊'], ['票券日期', '11.08 · 14:00']] as const) {
      const id = members(recolored, badgeRoot).find(id => recolored.elements[id]!.name.startsWith(name))!; assert(id);
      await selectPart(badgeRoot, id); await setText(content);
    }
    await save();
  });

  await check('Component palette replacement changes matching parts together and is one faithful Undo/Redo step', async () => {
    await selectLayer(textRoot); const before = await snapshot(), from = '#253d35', to = '#3f5e85';
    const fill = (paint: Paint): Paint => typeof paint === 'string' ? paint.slice(0, 7).toLowerCase() === from ? to + paint.slice(7) : paint : { ...paint, stops: paint.stops.map(stop => ({ ...stop, color: String(fill(stop.color)) })) };
    const expected = (element: PosterElement): PosterElement => {
      if (element.type === 'text' && 'defaultStyle' in element) return { ...element, defaultStyle: { ...element.defaultStyle, fill: fill(element.defaultStyle.fill) }, runs: element.runs.map(run => ({ ...run, style: { ...run.style, fill: fill(run.style.fill) } })) };
      return 'fill' in element ? { ...element, fill: fill(element.fill) } as PosterElement : element;
    };
    const changed = members(before, textRoot).filter(id => JSON.stringify(expected(before.elements[id])) !== JSON.stringify(before.elements[id]));
    assert(changed.length >= 3, 'The component must exercise one color shared by multiple independent parts');
    await editor.getByLabel(`组件颜色 ${from}`, { exact: true }).fill(to); await save();
    const recolored = await snapshot(); unchangedExcept(before, recolored, changed);
    for (const id of changed) {
      const old = before.elements[id]!;
      assert.deepEqual(normalized(recolored.elements[id]), normalized(expected(old)), 'Only matching fill colors in defaults and runs may change in each component part');
    }
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), before, 'One Undo must restore all colors, shapes and other compositions');
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), recolored, 'One Redo must restore the identical recolored tree');
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), before, 'The color round trip must leave the original design intact');
  });

  await check('Actual text corner handles scale font and effects; side handles only reflow the frame', async () => {
    await selectPart(textRoot, titleId);
    await editor.getByLabel('文字描边', { exact: true }).check(); await editor.getByLabel('文字描边颜色', { exact: true }).fill('#253d35');
    await editor.getByLabel('文字底色', { exact: true }).check(); await editor.getByLabel('文字底色颜色', { exact: true }).fill('#efe4ce');
    await editor.getByLabel('阴影效果', { exact: true }).check();
    await editor.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click(); await richDialog().getByLabel('文字样式范围', { exact: true }).selectOption('whole'); await richDialog().getByLabel('富文本字距', { exact: true }).fill('2'); await richDialog().getByRole('button', { name: '完成编辑', exact: true }).click(); await save();
    const before = await snapshot(); await resize(before, titleId, .82); await save();
    const corner = await snapshot(), ratio = proportionalText(textAt(before, titleId), textAt(corner, titleId));
    assert(ratio > .7 && ratio < .95, 'Corner must actually resize the selected text'); unchangedExcept(before, corner, [titleId]);
    for (let index = 0; index < 4; index++) near(textAt(corner, titleId).transform[index]!, textAt(before, titleId).transform[index]!, 'Existing text matrix scale');
    await resize(corner, titleId, 1.15, true); await save(); const edge = await snapshot();
    assert(textAt(edge, titleId).width > textAt(corner, titleId).width + 30); near(textAt(edge, titleId).height, textAt(corner, titleId).height, 'Edge preserves frame height');
    assert.deepEqual(typography(textAt(edge, titleId)), typography(textAt(corner, titleId)), 'Side handle must retain all glyph/effect metrics');
    await rotate(edge, titleId, 14); await save(); const rotated = await snapshot();
    assert.deepEqual(typography(textAt(rotated, titleId)), typography(textAt(edge, titleId)));
    near(textAt(rotated, titleId).width, textAt(edge, titleId).width, 'Rotation frame width'); near(textAt(rotated, titleId).height, textAt(edge, titleId).height, 'Rotation frame height');
    assert(Math.abs(textAt(rotated, titleId).transform[1] - textAt(edge, titleId).transform[1]) > .1, 'Rotation handle must change the matrix');
    await resize(rotated, titleId, 1.08); await save(); const resizedAgain = await snapshot();
    assert(proportionalText(textAt(rotated, titleId), textAt(resizedAgain, titleId)) > 1.02, 'A corner after rotation must scale typography exactly once');
    await writeFile(join(output, 'editable-text-transform.json'), JSON.stringify({ before: textAt(before, titleId), corner: textAt(corner, titleId), edge: textAt(edge, titleId), rotated: textAt(rotated, titleId), resizedAgain: textAt(resizedAgain, titleId) }, null, 2));
    // Return the heading to the original alignment for the final assembled design.
    // A rotation handle moves the origin around the center, so resetting only its angle leaves the heading displaced.
    await setNumber('旋转角度', 0); await setNumber('X', textAt(before, titleId).transform[4]); await setNumber('Y', textAt(before, titleId).transform[5]);
    await editor.getByLabel('文字描边', { exact: true }).uncheck();
    await editor.getByLabel('文字底色', { exact: true }).uncheck(); await editor.getByLabel('阴影效果', { exact: true }).uncheck(); await save();
  });

  await check('Actual vector handles preserve local path coordinates, stroke and ancestry', async () => {
    await selectPart(iconRoot, iconPath); const before = await snapshot(), original = before.elements[iconPath]; assert(original?.type === 'path');
    await resize(before, iconPath, 1.22); await save(); const corner = await snapshot(), scaled = corner.elements[iconPath]; assert(scaled?.type === 'path');
    const ratio = scaled.width / original.width; assert(ratio > 1.1); near(scaled.height / original.height, ratio, 'Path frame ratio'); near(scaled.strokeWidth / original.strokeWidth, ratio, 'Path stroke ratio');
    assert('geometry' in original && original.geometry.kind === 'polyline' && 'geometry' in scaled && scaled.geometry.kind === 'polyline');
    const originalPoints = original.geometry.points;
    scaled.geometry.points.forEach((value, index) => near(value, originalPoints[index]! * ratio, `Path point ${index} scales once`)); unchangedExcept(before, corner, [iconPath]);
    await resize(corner, iconPath, 1.18, true); await save(); const edge = await snapshot(), stretched = edge.elements[iconPath]; assert(stretched?.type === 'path');
    assert('geometry' in stretched); assert.deepEqual(stretched.geometry, scaled.geometry); assert.equal(stretched.width, scaled.width); assert.equal(stretched.strokeWidth, scaled.strokeWidth);
    assert.notDeepEqual(stretched.transform, scaled.transform, 'Anisotropic path resizing stays in its matrix'); assert.deepEqual(edge.elements[iconRoot], before.elements[iconRoot]);
  });

  await check('A grouped composition moves as a unit and ungrouping preserves every world transform', async () => {
    await selectLayer(textRoot); const before = await snapshot(), group = before.elements[textRoot]!;
    const start = point(worldTransform(before, textRoot), group.width / 2, group.height / 2);
    await drag(await screenPoint(before, start), await screenPoint(before, { x: start.x + 25, y: start.y + 95 })); await save();
    const moved = await snapshot(), deltaX = moved.elements[textRoot]!.transform[4] - group.transform[4], deltaY = moved.elements[textRoot]!.transform[5] - group.transform[5];
    assert(Math.abs(deltaX) > 10 && Math.abs(deltaY) > 50, 'Whole composition must move'); unchangedExcept(before, moved, [textRoot]);
    for (const id of members(before, textRoot)) { const old = worldTransform(before, id), expected = [...old] as Transform; expected[4] += deltaX; expected[5] += deltaY; sameMatrix(worldTransform(moved, id), expected, `Moved component ${id}`); }
    await selectLayer(iconRoot); const childIds = members(moved, iconRoot).filter(id => id !== iconRoot);
    await editor.getByRole('button', { name: '解组', exact: true }).click(); await save(); const ungrouped = await snapshot();
    assert.equal(ungrouped.elements[iconRoot], undefined);
    for (const id of childIds) { assert(ungrouped.pages[ungrouped.pageOrder[0]!]!.childIds.includes(id)); sameMatrix(worldTransform(ungrouped, id), worldTransform(moved, id), `Ungrouped part ${id}`); }
    await selectLayer(iconPath); await setPathFill('#253d35'); await save();
  });

  await check('Selected component export imports alongside the existing design and survives Host reopen', async () => {
    await selectLayer(badgeRoot); const before = await snapshot(), sourceIds = members(before, badgeRoot);
    const pending = page.waitForEvent('download', { timeout: 45000 }); await editor.getByRole('button', { name: '导出所选组件', exact: true }).click();
    const file = join(output, 'editable-ticket-component.poster'); await (await pending).saveAs(file);
    const portable = await importNativePoster(await readFile(file));
    assert.equal(portable.scene.pageOrder.length, 1); assert.equal(Object.keys(portable.scene.elements).length, sourceIds.length);
    const leafStyle = (element: PosterElement) => { const { transform: _transform, ...style } = element; return style; };
    for (const id of sourceIds) {
      const source = before.elements[id]!; if (source.type === 'group') continue;
      const restored = Object.values(portable.scene.elements).find(element => element.name === source.name); assert(restored); assert.deepEqual(normalized(leafStyle(restored)), normalized(leafStyle(source)));
    }
    await editor.getByTestId('component-upload').setInputFiles(file);
    await editor.locator(`[data-testid="poster-editor"][data-element-count="${Object.keys(before.elements).length + sourceIds.length}"]`).waitFor(); await save();
    const imported = await snapshot(); unchangedExcept(before, imported, []);
    const added = imported.pages[imported.pageOrder[0]!]!.childIds.filter(id => !before.elements[id]); assert.equal(added.length, 1);
    const importedRoot = added[0]!; assert.equal(members(imported, importedRoot).length, sourceIds.length);
    for (const id of members(imported, importedRoot)) {
      const element = imported.elements[id]!; if (element.type === 'group') continue;
      const source = sourceIds.map(id => before.elements[id]!).find(source => source.name === element.name); assert(source); assert.deepEqual(leafStyle(element), leafStyle(source));
    }
    await reload(); assert.deepEqual(await snapshot(), imported, 'Real Host reopen must retain the independently editable imported tree');
    await selectLayer(importedRoot); await editor.getByRole('button', { name: '删除元素', exact: true }).click(); await save();
    assert.deepEqual(await snapshot(), before, 'Removing the imported copy must not disturb the original design');
  });

  await check('Editable component design exports clean PNG, SVG and native files after save and reload', async () => {
    const saved = await snapshot(); await reload(); assert.deepEqual(await snapshot(), saved);
    assert.equal(Object.keys(saved.assets).length, 0);
    await selectLayer(textRoot); await drawn();
    assert(!((await editor.locator('.canvas-footer').innerText()).includes('文字溢出')), 'Component edits must fit their text frames');
    await page.screenshot({ path: join(output, 'editable-components-editor.png'), fullPage: true });
    const size = await activeSize(saved), png = await download('png', 'editable-components'); assert.equal(png.bytes.readUInt32BE(16), size.width); assert.equal(png.bytes.readUInt32BE(20), size.height);
    const svg = await download('svg', 'editable-components'); assert(!svg.bytes.toString('utf8').includes('<image'), 'All component artwork must remain vector/text');
    const native = await download('poster', 'editable-components'), restored = await importNativePoster(native.bytes);
    assert.deepEqual(normalized(restored.scene.elements), normalized(saved.elements)); assert.deepEqual(normalized(restored.scene.pages), normalized(saved.pages));
    await writeFile(join(output, 'editable-components.json'), JSON.stringify({ textRoot, titleId, badgeRoot, iconPath, elements: Object.keys(saved.elements).length, assets: Object.keys(saved.assets).length, pageSize: size, defaultPageSize: saved.pageSize }, null, 2));
  });
}
