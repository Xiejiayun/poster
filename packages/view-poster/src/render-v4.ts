import Konva from 'konva';
import { pathCommands, type OutlineCommand, type PathElementV4, type ShapeElementV4, type TextElementV4, type TextLayout } from '@unidocs/doctype-poster';
import { canvasPaint, setShapePaint } from './paint-render.js';

export function traceCommands(context: Konva.Context, commands: readonly OutlineCommand[]): void {
  context.beginPath();
  for (const command of commands) {
    if (command.type === 'M') context.moveTo(...command.values);
    else if (command.type === 'L') context.lineTo(...command.values);
    else if (command.type === 'Q') context.quadraticCurveTo(...command.values);
    else if (command.type === 'C') context.bezierCurveTo(...command.values);
    else context.closePath();
  }
}
export function commandsData(commands: readonly OutlineCommand[]): string {
  return commands.map(command => command.type + command.values.map(value => String(Math.round(value * 1e6) / 1e6)).join(' ')).join(' ');
}
export function makeV4Text(element: TextElementV4, layout: TextLayout | undefined): Konva.Shape {
  if (!layout) throw new Error('文字排版资源尚未就绪');
  const paths = layout.paths.map(path => {
    const style = element.runs[path.runIndex]?.style;
    if (!style) throw new Error('文字排版分段与文档不一致');
    return { commands: path.commands, fill: style.fill };
  });
  const node = new Konva.Shape({ width: element.width, height: element.height, listening: false, fill: '#000000', stroke: element.outline?.color, strokeWidth: element.outline?.width ?? 0, lineJoin: 'miter', miterLimit: 2,
    sceneFunc(context) {
      for (const path of paths) {
        traceCommands(context, path.commands);
        if (element.outline) { context.lineWidth = element.outline.width; context.strokeStyle = element.outline.color; context.stroke(); }
        context.fillStyle = canvasPaint(context._context, path.fill, element); context.fill();
      }
    } });
  // Overlapping glyphs and decorations form one source graphic. Reuse Konva's
  // existing stage buffer so opacity, blend and glyph shadow are applied once,
  // without allocating a persistent bitmap for every text element.
  node._useBufferCanvas = () => element.blendMode !== 'normal' || node.getAbsoluteOpacity() !== 1 || node.hasShadow();
  return node;
}
export function makeV4Path(element: PathElementV4): Konva.Shape {
  const commands = pathCommands(element.geometry);
  const node = new Konva.Shape({ width: element.width, height: element.height, listening: false, fillRule: element.fillRule,
    strokeWidth: element.strokeWidth, lineCap: element.lineCap, lineJoin: element.lineJoin, miterLimit: element.miterLimit,
    sceneFunc(context, shape) { traceCommands(context, commands); context.fillStrokeShape(shape); } });
  setShapePaint(node, element, element.fill, element.stroke); return node;
}
export function paintV4Shape(node: Konva.Shape, element: ShapeElementV4): void { setShapePaint(node, element, element.fill, element.stroke, { x: node.x(), y: node.y() }); }
