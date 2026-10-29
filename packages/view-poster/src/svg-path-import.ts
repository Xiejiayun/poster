import { assertPathGeometry, elementBase, multiplyTransform, pathBounds, transformPathGeometry, type BezierNode, type BezierSubpath, type PathElementV4, type PathGeometry, type Point, type Transform } from '@unidocs/doctype-poster';

const numberToken = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
/** A deliberately finite SVG path grammar. No source path string is persisted. */
export function parseSvgPath(data: string): PathGeometry {
  if (!data.trim() || data.length > 262144) throw new Error('SVG 路径为空或超过 256 KiB');
  let at = 0, command = '', previous = '', firstArgument = true, point: Point = [0, 0], first: Point = [0, 0], lastQuadratic: Point | null = null;
  const subpaths: BezierSubpath[] = []; let current: BezierSubpath | undefined;
  const space = () => { while (/\s/.test(data[at] ?? '') && at < data.length) at++; };
  const number = (): number => {
    space(); if (data[at] === ',') { if (firstArgument) throw new Error('SVG 路径命令后不能直接使用逗号'); at++; space(); }
    const token = numberToken.exec(data.slice(at)); if (!token) throw new Error(`SVG 路径在 ${at} 处缺少数值`);
    at += token[0].length; firstArgument = false; const value = Number(token[0]);
    if (!Number.isFinite(value) || Math.abs(value) > 65536) throw new Error('SVG 路径坐标越界'); return value;
  };
  const pair = (relative: boolean): Point => { const x = number(), y = number(); return relative ? [point[0] + x, point[1] + y] : [x, y]; };
  const line = (target: Point) => { if (!current) throw new Error('SVG 路径必须从 M 开始'); current.nodes.push({ anchor: target, mode: 'corner' }); point = target; };
  const cubic = (c1: Point, c2: Point, end: Point) => {
    if (!current) throw new Error('SVG 路径必须从 M 开始');
    current.nodes.at(-1)!.out = c1; current.nodes.push({ anchor: end, in: c2, mode: 'corner' }); point = end;
  };
  while (true) {
    space(); if (at >= data.length) break;
    if (/[A-Za-z]/.test(data[at])) { command = data[at++]; firstArgument = true; if (!'MmLlHhVvCcSsQqTtZz'.includes(command)) throw new Error(`不支持 SVG 路径命令 ${command}`); }
    else if (!command || command.toUpperCase() === 'Z') throw new Error('SVG 路径缺少命令');
    const upper = command.toUpperCase(), relative = command !== upper;
    if (upper === 'M') {
      point = pair(relative); first = [...point]; current = { closed: false, nodes: [{ anchor: [...point], mode: 'corner' }] }; subpaths.push(current);
      command = relative ? 'l' : 'L';
    } else if (upper === 'L') line(pair(relative));
    else if (upper === 'H') { const x = number(); line([relative ? point[0] + x : x, point[1]]); }
    else if (upper === 'V') { const y = number(); line([point[0], relative ? point[1] + y : y]); }
    else if (upper === 'C') { const c1 = pair(relative), c2 = pair(relative), end = pair(relative); cubic(c1, c2, end); }
    else if (upper === 'S') {
      const handle = ['C', 'S'].includes(previous) ? current?.nodes.at(-1)?.in : undefined;
      const c1: Point = handle ? [2 * point[0] - handle[0], 2 * point[1] - handle[1]] : [...point];
      const c2 = pair(relative), end = pair(relative); cubic(c1, c2, end);
    } else if (upper === 'Q' || upper === 'T') {
      const control: Point = upper === 'Q' ? pair(relative) : ['Q', 'T'].includes(previous) && lastQuadratic ? [2 * point[0] - lastQuadratic[0], 2 * point[1] - lastQuadratic[1]] : [...point];
      const end = pair(relative), start = point;
      cubic([start[0] + (control[0] - start[0]) * 2 / 3, start[1] + (control[1] - start[1]) * 2 / 3], [end[0] + (control[0] - end[0]) * 2 / 3, end[1] + (control[1] - end[1]) * 2 / 3], end);
      lastQuadratic = control;
    } else {
      if (!current) throw new Error('SVG 闭合命令缺少子路径');
      // Merge an explicit final point at the start; keep its incoming cubic handle.
      const last = current.nodes.at(-1)!;
      if (current.nodes.length > 2 && last.anchor[0] === first[0] && last.anchor[1] === first[1]) { if (last.in) current.nodes[0].in = last.in; current.nodes.pop(); }
      current.closed = true; point = [...first]; current = undefined;
    }
    if (upper !== 'Q' && upper !== 'T') lastQuadratic = null;
    previous = upper;
    if (subpaths.reduce((sum, subpath) => sum + subpath.nodes.length, 0) > 2000) throw new Error('SVG 路径节点预算超限');
  }
  const result: PathGeometry = { kind: 'bezier', subpaths }; assertPathGeometry(result); return result;
}

function numbers(source: string): number[] {
  if (/^\s*,|,\s*$|,\s*,/.test(source)) throw new Error('SVG 数值列表分隔符无效');
  const tokens = source.trim().split(/[\s,]+/).filter(Boolean);
  if (tokens.some(token => numberToken.exec(token)?.[0] !== token)) throw new Error('SVG 数值列表无效');
  const result = tokens.map(Number); if (result.some(value => !Number.isFinite(value))) throw new Error('SVG 数值必须有限'); return result;
}
export function parseSvgTransform(source: string): Transform {
  let transform: Transform = [1, 0, 0, 1, 0, 0], rest = source.trim();
  while (rest) {
    const match = /^(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*/.exec(rest);
    if (!match) throw new Error('不支持 SVG 变换');
    const v = numbers(match[2]); let next: Transform;
    if (match[1] === 'matrix' && v.length === 6) next = v as Transform;
    else if (match[1] === 'translate' && [1, 2].includes(v.length)) next = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (match[1] === 'scale' && [1, 2].includes(v.length)) next = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (match[1] === 'rotate' && [1, 3].includes(v.length)) {
      const radians = v[0] * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians), x = v[1] ?? 0, y = v[2] ?? 0;
      next = [c, s, -s, c, x - c * x + s * y, y - s * x - c * y];
    } else if (['skewX', 'skewY'].includes(match[1]) && v.length === 1) next = match[1] === 'skewX' ? [1, 0, Math.tan(v[0] * Math.PI / 180), 1, 0, 0] : [1, Math.tan(v[0] * Math.PI / 180), 0, 1, 0, 0];
    else throw new Error('SVG 变换参数无效');
    transform = multiplyTransform(transform, next); rest = rest.slice(match[0].length);
    if (rest.startsWith(',')) { rest = rest.slice(1).trimStart(); if (!rest) throw new Error('SVG 变换不能以逗号结束'); }
  }
  if (transform.some(value => !Number.isFinite(value)) || Math.abs(transform[0] * transform[3] - transform[1] * transform[2]) < 1e-8) throw new Error('SVG 变换不可逆');
  return transform;
}
function svgColor(value: string): string {
  if (value === 'none') return 'transparent';
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map(c => c + c).join('');
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value) || value === 'transparent') return value;
  if (value === 'black') return '#000000'; if (value === 'white') return '#ffffff';
  throw new Error('SVG 仅支持十六进制纯色填充和描边');
}
const paintAttributes = ['fill', 'stroke', 'stroke-width', 'fill-rule', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit'];
/** External references, CSS, filters, masks, text and arc commands are rejected. */
export function importEditableSvg(source: string): PathElementV4[] {
  if (source.length > 524288 || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('SVG 文件超过预算或包含不支持的声明');
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'svg') throw new Error('SVG XML 无效');
  const output: PathElementV4[] = []; let visited = 0;
  const visit = (node: Element, inherited: Record<string, string>, parent: Transform, depth: number) => {
    if (++visited > 128 || depth > 16) throw new Error('SVG 元素或嵌套预算超限');
    const tag = node.localName;
    if (!['svg', 'g', 'path'].includes(tag) || tag === 'svg' && depth !== 0) throw new Error(`不支持 SVG 元素 ${tag}，请使用仅包含路径的 SVG`);
    const allowed = new Set([...paintAttributes, 'id', 'transform', 'opacity', ...(tag === 'path' ? ['d'] : tag === 'svg' ? ['xmlns', 'viewBox', 'width', 'height', 'version', 'preserveAspectRatio'] : [])]);
    for (const attr of node.attributes) if (!allowed.has(attr.name)) throw new Error(`不支持 SVG 属性 ${attr.name}`);
    const paint = { ...inherited }; for (const attr of paintAttributes) if (node.hasAttribute(attr)) paint[attr] = node.getAttribute(attr)!;
    let transform = multiplyTransform(parent, parseSvgTransform(node.getAttribute('transform') ?? ''));
    const opacity = node.hasAttribute('opacity') ? Number(node.getAttribute('opacity')) : 1;
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1 || tag !== 'path' && opacity !== 1) throw new Error('SVG 组合透明度不能无损转换');
    if (tag === 'svg' && node.hasAttribute('viewBox')) {
      const view = numbers(node.getAttribute('viewBox')!); if (view.length !== 4 || view[2] <= 0 || view[3] <= 0) throw new Error('SVG viewBox 无效');
      const width = Number(node.getAttribute('width') ?? view[2]), height = Number(node.getAttribute('height') ?? view[3]);
      if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 65536)) throw new Error('SVG 尺寸无效');
      const aspect = node.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet';
      if (!['none', 'xMidYMid', 'xMidYMid meet'].includes(aspect)) throw new Error('不支持 SVG preserveAspectRatio');
      const scale = Math.min(width / view[2], height / view[3]);
      const sx = aspect === 'none' ? width / view[2] : scale, sy = aspect === 'none' ? height / view[3] : scale;
      transform = multiplyTransform(transform, [sx, 0, 0, sy, (width - view[2] * sx) / 2 - view[0] * sx, (height - view[3] * sy) / 2 - view[1] * sy]);
    }
    if (tag === 'path') {
      if (node.children.length) throw new Error('SVG path 不能包含子元素');
      const geometry = parseSvgPath(node.getAttribute('d') ?? ''), bounds = pathBounds(geometry);
      const lineCap = paint['stroke-linecap'] ?? 'butt', lineJoin = paint['stroke-linejoin'] ?? 'miter', fillRule = paint['fill-rule'] ?? 'nonzero';
      const strokeWidth = Number(paint['stroke-width'] ?? 1), miterLimit = Number(paint['stroke-miterlimit'] ?? 4);
      if (!['butt', 'round', 'square'].includes(lineCap) || !['miter', 'round', 'bevel'].includes(lineJoin) || !['nonzero', 'evenodd'].includes(fillRule) || !Number.isFinite(strokeWidth) || strokeWidth < 0 || strokeWidth > 512 || !Number.isFinite(miterLimit) || miterLimit < 1 || miterLimit > 100) throw new Error('SVG 路径描边设置无效');
      output.push({ ...elementBase(node.id || '导入矢量路径', Math.max(.1, bounds.width), Math.max(.1, bounds.height), 0, 0), type: 'path', blendMode: 'normal', opacity,
        transform: multiplyTransform(transform, [1, 0, 0, 1, bounds.x, bounds.y]), geometry: transformPathGeometry(geometry, [1, 0, 0, 1, -bounds.x, -bounds.y]),
        fill: svgColor(paint.fill ?? '#000000'), stroke: svgColor(paint.stroke ?? 'none'), strokeWidth, fillRule: fillRule as PathElementV4['fillRule'], lineCap: lineCap as PathElementV4['lineCap'], lineJoin: lineJoin as PathElementV4['lineJoin'], miterLimit });
    } else for (const child of node.children) visit(child, paint, transform, depth + 1);
    for (const child of node.childNodes) if (child.nodeType === 3 && child.textContent?.trim()) throw new Error('SVG 包含不支持的文字内容');
  };
  visit(document.documentElement, {}, [1, 0, 0, 1, 0, 0], 0); if (!output.length) throw new Error('SVG 没有可导入的路径'); return output;
}
