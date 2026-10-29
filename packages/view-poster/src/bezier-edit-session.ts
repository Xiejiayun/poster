import { assertPathGeometry, polylineToBezier, setBezierNodeMode, splitBezierSegment, type BezierNode, type PathGeometry, type Point } from '@unidocs/doctype-poster';

export type BezierGeometry = Extract<PathGeometry, { kind: 'bezier' }>;
export function moveBezierPoint(geometry: BezierGeometry, subpath: number, index: number, part: 'anchor' | 'in' | 'out', target: Point): BezierGeometry {
  const next = structuredClone(geometry), node = next.subpaths[subpath]?.nodes[index]; if (!node) throw new Error('路径节点不存在');
  if (part === 'anchor') {
    const dx = target[0] - node.anchor[0], dy = target[1] - node.anchor[1]; node.anchor = [...target];
    if (node.in) node.in = [node.in[0] + dx, node.in[1] + dy]; if (node.out) node.out = [node.out[0] + dx, node.out[1] + dy];
  } else {
    const other = part === 'in' ? 'out' : 'in', length = node[other] ? Math.hypot(node[other][0] - node.anchor[0], node[other][1] - node.anchor[1]) : 0;
    node[part] = [...target];
    if (node.mode !== 'corner') {
      const dx = target[0] - node.anchor[0], dy = target[1] - node.anchor[1], distance = Math.hypot(dx, dy);
      if (!distance) node.mode = 'corner';
      else { const factor = node.mode === 'symmetric' ? 1 : length / distance; node[other] = [node.anchor[0] - dx * factor, node.anchor[1] - dy * factor]; }
    }
  }
  assertPathGeometry(next); return next;
}
/** One local path transaction. The caller publishes only finish(), once. */
export class BezierEditSession {
  geometry: BezierGeometry;
  constructor(geometry: PathGeometry) { this.geometry = geometry.kind === 'polyline' ? polylineToBezier(geometry) : structuredClone(geometry); }
  move(subpath: number, node: number, part: 'anchor' | 'in' | 'out', target: Point): void { this.geometry = moveBezierPoint(this.geometry, subpath, node, part, target); }
  mode(subpath: number, node: number, mode: BezierNode['mode']): void { this.geometry = setBezierNodeMode(this.geometry, subpath, node, mode); }
  split(subpath: number, segment: number): void { this.geometry = splitBezierSegment(this.geometry, subpath, segment, .5); }
  finish(): PathGeometry { assertPathGeometry(this.geometry); return structuredClone(this.geometry); }
}
