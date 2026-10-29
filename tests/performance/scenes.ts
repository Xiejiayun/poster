import { BUILTIN_FONTS, createPosterPage, elementBase, initialPosterScene, migratePosterSceneToV4, type PosterDraftScene } from '../../packages/doctype-poster/src/index.ts';

export const PERFORMANCE_SEED = 0x504f5354;
// At the fixed viewport's fit zoom, leave visible artwork between the real
// transform handles so bitmap probes cannot mistake an anchor for the artwork.
export const PERFORMANCE_TARGET = Object.freeze({ id: 'performance-target', x: 96, y: 96, width: 160, height: 128, color: '#e41b94' });

/** Fixed, visible artwork: one probe rectangle and a seeded mix of text/shapes.
 * It tests active-page work; real photographic multi-page designs have separate E2E coverage. */
export function performanceScene(count: 100 | 500 | 2000): PosterDraftScene {
  const scene = initialPosterScene(3);
  if (Number(scene.schemaVersion) < 2) throw new Error('Capture the v1 fixtures and implement the v2 capacity contract before running this benchmark.');
  scene.pageSize = { width: 1200, height: 1600 };
  scene.pages['page-1'] = createPosterPage(scene.schemaVersion, { name: `${count} elements`, background: '#ffffff', childIds: [], size: scene.pageSize });
  scene.fonts = { 'noto-regular': BUILTIN_FONTS['noto-regular']! };
  const target = PERFORMANCE_TARGET;
  scene.elements[target.id] = { ...elementBase('性能探针', target.width, target.height, target.x, target.y), type: 'shape', kind: 'rect', fill: target.color, stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  scene.pages['page-1'].childIds.push(target.id);
  // Default snapping stays enabled in the benchmark. This same-width reference
  // supplies an exact x=128 alignment after the 32px drag without Y snapping.
  scene.elements['performance-snap-reference'] = { ...elementBase('吸附参照', target.width, 32, target.x + 32, 272), type: 'shape', kind: 'rect', fill: '#2c617c', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
  scene.pages['page-1'].childIds.push('performance-snap-reference');
  let state = PERFORMANCE_SEED;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 0x100000000; };
  for (let index = 2; index < count; index++) {
    // Keep every real snapping candidate, but place the grid beyond the probe's
    // left/center/right anchors. Otherwise integer mouse coordinates at fit zoom
    // can make an unrelated random grid edge closer than the fixed reference.
    const id = `performance-${index}`, column = (index - 1) % 30, row = Math.floor((index - 1) / 30);
    const base = elementBase(`图层 ${index}`, 22, 16, 400 + column * 26 + random() / 4, 320 + row * 18 + random() / 4);
    scene.elements[id] = index % 5 === 0
      ? { ...base, type: 'text', text: '节点', fontId: 'noto-regular', fontSize: 8, fill: '#24463a', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top' }
      : { ...base, type: 'shape', kind: index % 2 ? 'rect' : 'ellipse', fill: index % 3 ? '#587665' : '#bd885d', stroke: 'transparent', strokeWidth: 0, cornerRadius: 0 };
    scene.pages['page-1'].childIds.push(id);
  }
  return migratePosterSceneToV4(scene);
}
