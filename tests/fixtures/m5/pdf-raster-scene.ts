import Konva from 'konva';
import { initialPosterScene, type PosterDraftSceneV4, type PosterElementV4 } from '@unidocs/doctype-poster';
import type { PageResourceLease } from '../../../packages/view-poster/src/page-resources.js';
import { makeElement } from '../../../packages/view-poster/src/render.js';
import { setShapePaint } from '../../../packages/view-poster/src/paint-render.js';
import type { Rect } from '../../../packages/view-poster/src/print-settings.js';

const sha = async (data: Uint8Array | Uint8ClampedArray) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(data)))].map(x => x.toString(16).padStart(2, '0')).join('');
const union = (a: Rect, b: Rect): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x), height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y) });
const intersection = (a: Rect, b: Rect): Rect | undefined => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height); return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined; };
const expand = (a: Rect, margin: number): Rect => ({ x: a.x - margin, y: a.y - margin, width: a.width + margin * 2, height: a.height + margin * 2 });
const integer = (a: Rect): Rect => ({ x: Math.floor(a.x), y: Math.floor(a.y), width: Math.ceil(a.x + a.width) - Math.floor(a.x), height: Math.ceil(a.y + a.height) - Math.floor(a.y) });

function fixture(shift = 0) {
  const scene = initialPosterScene(4); scene.pageSize = scene.pages['page-1'].size = { width: 384, height: 256 }; scene.pages['page-1'].background = 'transparent';
  const shape = (x: number, y: number, width: number, height: number, extra: Partial<PosterElementV4> = {}): PosterElementV4 => ({ type: 'shape', name: 'probe', transform: [1, 0, 0, 1, x + shift, y + shift], width, height, opacity: 1, hidden: false, locked: false, blendMode: 'normal', kind: 'rect', cornerRadius: 0, fill: '#ff722b', stroke: 'transparent', strokeWidth: 0, ...extra } as PosterElementV4);
  scene.elements = {
    backing: shape(25, 30, 180, 95, { fill: '#3779c080' } as any),
    gradient: shape(75, 35, 100, 105, { fill: { kind: 'linear', from: [0, 0], to: [1, 1], stops: [{ offset: .1, color: '#ff000000' }, { offset: .5, color: '#33ccffaa' }, { offset: .5, color: '#ffff0066' }, { offset: .9, color: '#ff00ffcc' }] } } as any),
    positive: shape(-44, 75, 24, 35, { opacity: .6, stroke: '#14331d', strokeWidth: 8, shadow: { color: '#080f21cc', blur: 0, offsetX: 85, offsetY: 0 } } as any),
    negative: shape(365, 188, 22, 24, { opacity: .55, stroke: '#662255', strokeWidth: 6, shadow: { color: '#000000dd', blur: 0, offsetX: -85, offsetY: -10 } } as any),
    transformed: { type: 'group', name: 'parent', transform: [-1, .2, .35, 1.4, 300 + shift, 30 + shift], width: 90, height: 70, opacity: .65, hidden: false, locked: false, blendMode: 'normal', childIds: ['blurred'] },
    blurred: { ...shape(5, 5, 45, 28, { fill: '#f63325', stroke: '#301628', strokeWidth: 6, shadow: { color: '#111133ee', blur: 8, offsetX: 12, offsetY: -8 } } as any), transform: [1, 0, 0, 1, 5, 5] },
    top: shape(105, 78, 105, 52, { fill: '#faff88', opacity: .45, blendMode: 'multiply' } as any),
    marker: shape(335, 15, 15, 11, { fill: '#00ff88' } as any),
  };
  for (const [index, fit, mask] of [[0, 'contain', 'rect'], [1, 'cover', 'rect'], [2, 'cover', 'diamond']] as const) {
    scene.elements[`photo-${index}`] = { type: 'image', name: 'image mapping', transform: [1, 0, 0, 1, 20 + index * 100 + shift, 155 + shift], width: 70, height: 80, opacity: .8, hidden: false, locked: false, blendMode: 'normal', assetId: 'photo', fit, mask, crop: fit === 'contain' ? { x: 0, y: 0, width: 1, height: 1 } : { x: .2, y: .1, width: .35, height: .64 }, adjustments: { brightness: .08, contrast: 12, saturation: -.15, grayscale: false } };
  }
  scene.pages['page-1'].childIds = Object.keys(scene.elements).filter(id => id !== 'blurred');
  return scene;
}

function reference(scene: PosterDraftSceneV4, lease: PageResourceLease, work: Rect, scale: number, output: Rect, shift: number) {
  const stage = new Konva.Stage({ container: document.createElement('div'), width: 0, height: 0 });
  stage.bufferCanvas.setPixelRatio(1); stage.bufferHitCanvas.setPixelRatio(1);
  const layer = new Konva.Layer({ listening: false }); layer.getCanvas().setPixelRatio(1); layer.getHitCanvas().setPixelRatio(1); stage.add(layer); stage.size({ width: work.width, height: work.height });
  const root = new Konva.Group({ x: -work.x, y: -work.y, scaleX: scale, scaleY: scale });
  const bg = new Konva.Rect({ x: -16 + shift, y: -16 + shift, width: 416, height: 288 });
  setShapePaint(bg, { width: 384, height: 256 }, scene.pages['page-1'].background, 'transparent', { x: -16 + shift, y: -16 + shift }); root.add(bg);
  for (const id of scene.pages['page-1'].childIds) root.add(makeElement(scene, id, lease));
  layer.add(root); layer.drawScene();
  const data = layer.getNativeCanvasElement().getContext('2d')!.getImageData(output.x - work.x, output.y - work.y, output.width, output.height).data;
  // Work dependencies use actual reconstructed transforms and buffer predicates.
  const shadows = root.find((node: Konva.Node) => node instanceof Konva.Shape).filter((node: any) => node.hasShadow?.()).map((node: any) => {
    const abs = node.getAbsoluteScale(), source = node.getClientRect({ skipShadow: true });
    return { source: { x: source.x + work.x, y: source.y + work.y, width: source.width, height: source.height }, dx: node.shadowOffsetX() * abs.x, dy: node.shadowOffsetY() * abs.y, blur: node.shadowBlur() * Math.min(Math.abs(abs.x), Math.abs(abs.y)), buffered: node._useBufferCanvas() };
  });
  const sources = root.find((node: Konva.Node) => node instanceof Konva.Shape && node.name() !== 'hit-area' && node !== bg).map(node => { const rect = node.getClientRect({ skipShadow: true }); return { x: rect.x + work.x, y: rect.y + work.y, width: rect.width, height: rect.height }; }); stage.destroy(); return { data, shadows, sources };
}

export { fixture, reference, intersection, union, expand, integer, sha };
