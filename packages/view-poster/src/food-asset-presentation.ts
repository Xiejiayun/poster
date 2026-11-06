import type { FoodAssetResource } from './food-asset-pack.js';

/** Review descriptions remain intact in provenance and tooltips; this short
 * label groups their actual visual medium for the catalog filter. */
export function foodAssetStyleLabel(resource: Pick<FoodAssetResource, 'type' | 'style'>): string {
  if (resource.type === 'photography') return /自然光/.test(resource.style) ? '自然光摄影' : /俯拍|top.down|overhead/i.test(resource.style) ? '俯拍摄影' : '摄影';
  if (resource.type === 'realistic_cutout') return '写实透明';
  if (resource.type === 'render_3d') return '黏土 3D';
  if (/丝网|screenprint|分色版画/i.test(resource.style)) return '丝网印刷';
  if (/彩铅|排线/.test(resource.style)) return '彩铅';
  if (/剪纸/.test(resource.style)) return '剪纸拼贴';
  if (/水粉/.test(resource.style)) return '水粉';
  if (/水彩|淡彩/.test(resource.style)) return '水彩';
  if (/扁平|色块|几何/.test(resource.style)) return '扁平插画';
  return '插画';
}
