import React, { useLayoutEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { centerCrop, effectivePageSize, invertTransform, multiplyTransform, type PosterDraftScene, type PosterOperation, type LocalAssetBytes, type Transform } from '@unidocs/doctype-poster';
import { setShapePaint } from './paint-render.js';
import { resizedElementStyle } from './geometry.js';
import { screenToPage, type Camera, type ViewportPoint, type ViewportSize } from './viewport-camera.js';
import { acquirePageResources, pageResourceKey, applyElementNodeProps, makeElement, replaceElementVisuals, isResourceBudgetError, type PageResourceLease } from './render.js';
import type { CanvasInteractionHandle } from './canvas-interaction.js';

export interface CanvasResourceState { pageId: string; key: string; status: 'loading' | 'ready' | 'error'; version: number; textLayouts?: PageResourceLease['textLayouts'] }
export interface CanvasProps {
  hitTest: React.RefObject<((point: ViewportPoint) => boolean) | null>;
  interaction?: React.RefObject<CanvasInteractionHandle | null>;
  camera: Camera; viewportSize: ViewportSize; drawing: { color: string; width: number } | null;
  pageId: string; snap: boolean; grid: boolean; scene: PosterDraftScene; bytes: LocalAssetBytes;
  selected: string[]; markerIds: string[]; readonly: boolean;
  onDraw(points: number[]): void; onSelect(ids: string[]): void; onText(id: string): void; onImage(id: string): void;
  onOperations(operations: PosterOperation[]): boolean; onError(message: string): void;
  onResourceState(state: CanvasResourceState): void;
  onRetryResources?(): void;
}
type Entry = { id: string; parent: string | null; children: string[]; world: Transform; locked: boolean };

/** Index only the current page. No identities from a mutable public scene are
 * trusted across updates, and every node/event handler belongs to this Stage. */
class CanvasController implements CanvasInteractionHandle {
  readonly stage: Konva.Stage;
  readonly layer = new Konva.Layer();
  readonly artwork = new Konva.Group();
  readonly background = new Konva.Rect({ listening: false });
  readonly guides = new Konva.Group({ listening: false });
  readonly grid = new Konva.Group({ listening: false });
  readonly markers = new Konva.Group({ listening: false });
  readonly marquee: Konva.Rect;
  readonly transformer: Konva.Transformer;
  readonly nodes = new Map<string, Konva.Group>();
  readonly visuals = new Map<string, string>();
  readonly properties = new Map<string, string>();
  entries = new Map<string, Entry>();
  p: CanvasProps;
  lease?: PageResourceLease;
  leaseKey = ''; wanted = ''; requestedPage = ''; contentKey = ''; controlsKey = ''; gridKey = ''; markerKey = '';
  loading = false; error = ''; disposed = false; generation = 0;
  cancelling = false; suspended = false; cancelledTail = false; pressStarted = false;
  guardDoubleTap = false; lastFreshTap: string | null = null; allowDoubleTap = false;
  coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  readonly removers: (() => void)[] = [];
  abort?: AbortController;
  selectionStart: ViewportPoint | null = null; selectionMoved = false;
  stroke: Konva.Line | null = null; points: number[] = [];
  dragLeader: string | null = null; draggedIds: string[] = [];
  readonly accent: string;
  constructor(container: HTMLDivElement, p: CanvasProps, readonly report: (loading: boolean, error: string) => void) {
    this.p = p;
    const theme = getComputedStyle(container);
    this.accent = theme.getPropertyValue('--ud-accent').trim();
    this.stage = new Konva.Stage({ container, width: p.viewportSize.width, height: p.viewportSize.height });
    this.marquee = new Konva.Rect({ fill: theme.getPropertyValue('--ud-canvas-selection').trim(), stroke: this.accent, listening: false, visible: false });
    this.transformer = new Konva.Transformer({ rotateEnabled: true, flipEnabled: false, keepRatio: true, shiftBehavior: 'none', borderStroke: this.accent, anchorStroke: this.accent, anchorFill: theme.getPropertyValue('--ud-bg-surface').trim(), anchorSize: 8, padding: 2, boundBoxFunc: (old, next) => Math.abs(next.width) < 12 || Math.abs(next.height) < 12 ? old : next });
    this.transformer.anchorStyleFunc(anchor => {
      // Transformer anchors have a screen-pixel coordinate system. Expand only
      // their hit canvas; the visible handle and artwork geometry stay intact.
      anchor.hitStrokeWidth(this.coarse ? 36 : 10);
    });
    this.artwork.add(this.background); this.layer.add(this.artwork, this.grid, this.markers, this.guides, this.marquee, this.transformer); this.stage.add(this.layer);
    this.stage.on('mousedown touchstart', event => this.pointerDown(event));
    this.stage.on('mousemove touchmove', () => this.pointerMove());
    this.stage.on('mouseup touchend', event => this.pointerUp(event));
    this.stage.on('click tap', event => { if (this.editable && !this.cancelledTail && !this.p.drawing && event.target === this.stage && !this.selectionMoved) { this.lastFreshTap = null; this.p.onSelect([]); } this.selectionMoved = false; });
    this.transformer.on('transformend', () => this.finishTransform());
    p.hitTest.current = point => !!this.stage.getIntersection(point);
    const cancel = () => this.cancel(), hidden = () => { if (document.hidden) this.cancel(); };
    const begin = () => { if (this.editable) { this.cancelledTail = false; this.pressStarted = true; } };
    const end = (event: MouseEvent | TouchEvent) => {
      // Leaving the viewport is not a commit. A real release may finish a
      // stroke/marquee outside it; cancellation always takes the rollback path.
      if (this.stroke || this.selectionStart) this.pointerUp({ evt: event } as Konva.KonvaEventObject<MouseEvent | TouchEvent>);
      this.pressStarted = false;
    };
    container.addEventListener('mousedown', begin, true); container.addEventListener('touchstart', begin, true);
    window.addEventListener('mouseup', end); window.addEventListener('touchend', end);
    // Capture runs before Konva's touchcancel/dragend compatibility cleanup.
    window.addEventListener('pointercancel', cancel, true); window.addEventListener('touchcancel', cancel, true); window.addEventListener('blur', cancel); document.addEventListener('visibilitychange', hidden);
    this.removers.push(() => { container.removeEventListener('mousedown', begin, true); container.removeEventListener('touchstart', begin, true); window.removeEventListener('mouseup', end); window.removeEventListener('touchend', end); window.removeEventListener('pointercancel', cancel, true); window.removeEventListener('touchcancel', cancel, true); window.removeEventListener('blur', cancel); document.removeEventListener('visibilitychange', hidden); });
  }
  get editable() { return !this.suspended && !this.p.readonly && !this.loading && !this.error && !!this.lease; }
  setPointerType(type: 'mouse' | 'touch' | 'pen') { const coarse = type !== 'mouse'; if (coarse !== this.coarse) { this.coarse = coarse; this.transformer.forceUpdate(); this.layer.draw(); } }
  suspend() { this.suspended = true; this.cancelledTail = true; this.cancel(); }
  resume() { this.suspended = false; this.refreshInteractivity(); }
  cancel() {
    this.cancelledTail ||= this.pressStarted || !!this.dragLeader || !!this.stroke || !!this.selectionStart || this.transformer.isTransforming();
    // Konva may count a canceled native touchend toward dbltap even when its
    // click callback was gated. Require two fresh completed taps after cancel;
    // do not mutate global Konva click timers or suppress by elapsed time.
    if (this.cancelledTail) { this.guardDoubleTap = true; this.lastFreshTap = null; this.allowDoubleTap = false; }
    this.pressStarted = false; this.cancelGesture(); this.refreshInteractivity();
  }
  refreshInteractivity() {
    this.controlsKey = '';
    if (this.lease && !this.loading && !this.error && !this.disposed) this.reconcile(this.lease, true);
    else { this.artwork.listening(false); this.transformer.listening(false); }
  }
  pointer() { const point = this.stage.getPointerPosition(); return point ? screenToPage(this.p.camera, point) : null; }
  setStatus(loading: boolean, error = '') {
    this.loading = loading; this.error = error;
    this.artwork.listening(this.editable); this.transformer.visible(!this.p.readonly && !loading && !error && !this.p.drawing); this.transformer.listening(this.editable);
    this.layer.batchDraw();
    this.report(loading, error);
    this.p.onResourceState({ pageId: this.p.pageId, key: this.wanted, status: loading ? 'loading' : error ? 'error' : 'ready', version: this.lease?.readyVersion ?? 0, textLayouts: this.lease?.textLayouts });
  }
  update(p: CanvasProps, retry = false) {
    const modeChanged = this.p.readonly !== p.readonly || this.p.pageId !== p.pageId || JSON.stringify(this.p.drawing) !== JSON.stringify(p.drawing);
    if (modeChanged) this.cancel();
    this.p = p;
    const cameraChanged = this.stage.x() !== p.camera.x || this.stage.y() !== p.camera.y || this.stage.scaleX() !== p.camera.zoom || this.stage.width() !== p.viewportSize.width || this.stage.height() !== p.viewportSize.height;
    if (cameraChanged) {
      if (this.stage.width() !== p.viewportSize.width || this.stage.height() !== p.viewportSize.height) this.stage.size(p.viewportSize);
      this.stage.position({ x: p.camera.x, y: p.camera.y }); this.stage.scale({ x: p.camera.zoom, y: p.camera.zoom });
      this.marquee.strokeWidth(1 / p.camera.zoom);
      for (const node of this.grid.getChildren()) (node as Konva.Line).strokeWidth(1 / p.camera.zoom);
      this.transformer.forceUpdate();
    }
    this.stage.container().style.cursor = p.drawing && this.editable ? 'crosshair' : '';
    let key: string;
    try { key = pageResourceKey(p.scene, p.bytes, p.pageId); }
    catch (error) { this.abort?.abort(); this.generation++; this.wanted = ''; this.setStatus(false, String(error instanceof Error ? error.message : error)); this.artwork.hide(); this.layer.draw(); return; }
    if (retry || key !== this.wanted || p.pageId !== this.requestedPage || (!this.lease && !this.loading && !this.error)) {
      this.wanted = key; this.requestResources();
    } else if (this.lease && !this.loading && !this.error) this.reconcile(this.lease, cameraChanged);
    // Drawing in this layout effect avoids an extra animation frame between a
    // committed camera update and its bitmap. Input gestures still use Konva batching.
    if (cameraChanged && (this.loading || this.error)) this.layer.draw();
  }
  requestResources() {
    this.abort?.abort(); const abort = new AbortController(); this.abort = abort;
    const generation = ++this.generation, pageId = this.p.pageId, key = this.wanted;
    this.requestedPage = pageId; this.setStatus(true); this.cancel();
    if (this.lease?.pageId !== pageId) this.artwork.hide();
    const current = () => !this.disposed && generation === this.generation && pageId === this.p.pageId && key === this.wanted;
    void (async () => {
      let next: PageResourceLease;
      try { next = await acquirePageResources(this.p.scene, this.p.bytes, pageId, { signal: abort.signal }); }
      catch (reason) {
        // A new full-size picture may fit by itself but not alongside the old
        // page. Drop only the rendered lease, preserving the document and history.
        if (!current() || !this.lease || !isResourceBudgetError(reason)) throw reason;
        this.clearArtwork(); this.lease.release(); this.lease = undefined; this.leaseKey = ''; this.layer.draw();
        next = await acquirePageResources(this.p.scene, this.p.bytes, pageId, { signal: abort.signal });
      }
      if (!current()) { next.release(); return; }
      let actual: string;
      try { actual = pageResourceKey(this.p.scene, this.p.bytes, this.p.pageId); }
      catch (reason) { next.release(); throw reason; }
      if (actual !== key) { next.release(); this.wanted = actual; this.requestResources(); return; }
      const previous = this.lease;
      try {
        this.lease = next; this.leaseKey = key; this.loading = false; this.error = '';
        this.artwork.show(); this.reconcile(next, true); this.setStatus(false);
      } catch (reason) {
        this.clearArtwork(); this.lease = undefined; this.leaseKey = ''; next.release(); throw reason;
      } finally { previous?.release(); }
    })().catch(reason => {
      if (!current()) return;
      this.artwork.hide(); this.setStatus(false, String(reason instanceof Error ? reason.message : reason)); this.layer.draw();
    });
  }
  pageIndex(): Map<string, Entry> {
    const result = new Map<string, Entry>(), scene = this.p.scene;
    const visit = (id: string, parent: string | null, inheritedLock: boolean, parentWorld: Transform): boolean => {
      const e = scene.elements[id], locked = inheritedLock || e.locked, children = e.type === 'group' ? [...e.childIds] : [];
      const entry: Entry = { id, parent, children, world: multiplyTransform(parentWorld, e.transform), locked };
      result.set(id, entry);
      let descendantLocked = false;
      for (const child of children) descendantLocked = visit(child, id, locked, entry.world) || descendantLocked;
      entry.locked ||= descendantLocked;
      return e.locked || descendantLocked;
    };
    for (const id of scene.pages[this.p.pageId].childIds) visit(id, null, false, [1, 0, 0, 1, 0, 0]);
    return result;
  }
  roots(ids = this.p.selected) {
    const selected = new Set(ids.filter(id => this.entries.has(id)));
    return [...selected].filter(id => { let parent = this.entries.get(id)?.parent; while (parent) { if (selected.has(parent)) return false; parent = this.entries.get(parent)?.parent; } return true; });
  }
  target(id: string, direct = false) {
    if (direct || this.p.selected.includes(id)) return id;
    let target = id, parent = this.entries.get(id)?.parent;
    while (parent) { target = parent; if (this.p.selected.includes(parent)) break; parent = this.entries.get(parent)?.parent; }
    return target;
  }
  translated(id: string, dx: number, dy: number): Transform {
    const parent = this.entries.get(id)?.parent, inverse = parent ? invertTransform(this.entries.get(parent)!.world) : [1, 0, 0, 1, 0, 0];
    const t: Transform = [...this.p.scene.elements[id].transform]; t[4] += inverse[0] * dx + inverse[2] * dy; t[5] += inverse[1] * dx + inverse[3] * dy; return t;
  }
  reconcile(resources: PageResourceLease, forceDraw = false) {
    const { scene, pageId } = this.p, page = scene.pages[pageId], pageSize = effectivePageSize(scene, pageId);
    const index = this.pageIndex();
    const contentKey = JSON.stringify([pageId, pageSize, page, [...index.keys()].map(id => [id, scene.elements[id]]), scene.fonts, resources.key, resources.readyVersion]);
    const changed = contentKey !== this.contentKey;
    if (changed) {
      this.entries = index;
      this.artwork.setAttrs({ clipWidth: pageSize.width, clipHeight: pageSize.height });
      this.background.setAttrs({ width: pageSize.width, height: pageSize.height }); setShapePaint(this.background, pageSize, page.background);
      const created = new Set<string>();
      for (const id of index.keys()) if (!this.nodes.has(id)) {
        const node = makeElement(scene, id, resources, { children: false }); this.nodes.set(id, node); this.bind(node); created.add(id);
      }
      // Move survivors before deleting old parents, including ungroup/reparent.
      for (const [id, entry] of index) {
        const node = this.nodes.get(id)!, parent = entry.parent ? this.nodes.get(entry.parent)! : this.artwork;
        if (node.getParent() !== parent) node.moveTo(parent);
      }
      for (const [id, node] of this.nodes) if (!index.has(id)) { node.destroy(); this.nodes.delete(id); this.visuals.delete(id); this.properties.delete(id); }
      for (const [id, node] of this.nodes) {
        const element = scene.elements[id];
        const propertyKey = JSON.stringify([element.transform, element.width, element.height, element.opacity, element.hidden, 'blendMode' in element ? element.blendMode : 'normal']);
        if (this.properties.get(id) !== propertyKey) { if (!created.has(id)) applyElementNodeProps(node, scene, id); this.properties.set(id, propertyKey); }
        const { transform: _transform, opacity: _opacity, hidden: _hidden, locked: _locked, name: _name, ...visual } = element;
        if ('childIds' in visual) delete (visual as Partial<typeof visual>).childIds;
        // Hidden text can have been constructed before its font was requested.
        // Recreate its measured lines after font readiness changes, keeping the
        // outer node and its gestures stable. Image placeholders also use text.
        const fontVersion = element.type === 'text' || (element.type === 'image' && !element.assetId) ? resources.readyVersion : null;
        const visualKey = JSON.stringify([visual, element.type === 'text' ? 'defaultStyle' in element ? resources.textLayouts.get(id)?.inputDigest : scene.fonts[element.fontId] : null, fontVersion, resources.imageSources.get(id)?.variantKey]);
        if (this.visuals.get(id) !== visualKey) { if (!created.has(id)) replaceElementVisuals(node, scene, id, resources); this.visuals.set(id, visualKey); }
      }
      const order = (ids: string[]) => ids.forEach((id, position) => {
        const node = this.nodes.get(id)!, target = position + 1;
        // Konva splices and reindexes all siblings even for an unchanged index.
        if (node.zIndex() !== target) node.zIndex(target);
      });
      order(page.childIds); for (const entry of index.values()) if (entry.children.length) order(entry.children);
      this.contentKey = contentKey;
    }
    const controlsKey = JSON.stringify([contentKey, this.p.selected, this.p.readonly, this.p.drawing, this.suspended]);
    const controlsChanged = controlsKey !== this.controlsKey;
    if (controlsKey !== this.controlsKey) {
      const roots = this.roots(), selectedRoots = new Set(roots), selectedDescendants = new Set(this.p.selected.filter(id => !selectedRoots.has(id)));
      // A selected ancestor owns the gesture even when the pointer hits a
      // selected descendant; its local transform must remain inside that root.
      for (const [id, node] of this.nodes) node.draggable(this.editable && !this.p.drawing && !this.entries.get(id)?.locked && !selectedDescendants.has(id) && this.target(id) === id);
      this.transformer.nodes(!this.p.readonly && !this.p.drawing ? roots.filter(id => !this.entries.get(id)?.locked).map(id => this.nodes.get(id)!) : []);
      this.transformer.visible(!this.p.readonly && !this.p.drawing); this.transformer.listening(this.editable); this.artwork.listening(this.editable); this.controlsKey = controlsKey;
    }
    const gridKey = JSON.stringify([this.p.grid, this.p.readonly, pageSize]);
    const gridChanged = gridKey !== this.gridKey;
    if (gridKey !== this.gridKey) {
      this.grid.destroyChildren();
      if (this.p.grid && !this.p.readonly) {
        for (let x = 100; x < pageSize.width; x += 100) this.grid.add(new Konva.Line({ points: [x, 0, x, pageSize.height], stroke: this.accent, opacity: .14, strokeWidth: 1 / this.p.camera.zoom, listening: false }));
        for (let y = 100; y < pageSize.height; y += 100) this.grid.add(new Konva.Line({ points: [0, y, pageSize.width, y], stroke: this.accent, opacity: .14, strokeWidth: 1 / this.p.camera.zoom, listening: false }));
      }
      this.gridKey = gridKey;
    }
    const markerKey = JSON.stringify([contentKey, this.p.markerIds]);
    const markersChanged = markerKey !== this.markerKey;
    if (markerKey !== this.markerKey) {
      this.markers.destroyChildren();
      for (const id of this.p.markerIds) { const node = this.nodes.get(id); if (node) this.markers.add(new Konva.Rect({ ...node.getClientRect({ relativeTo: this.layer }), stroke: '#64745c', strokeWidth: 4, dash: [12, 8], listening: false })); }
      this.markerKey = markerKey;
    }
    if (changed) this.transformer.forceUpdate();
    if (forceDraw || changed || controlsChanged || gridChanged || markersChanged) this.layer.draw();
  }
  clearArtwork() {
    this.transformer.nodes([]);
    for (const node of this.nodes.values()) node.remove();
    for (const node of this.nodes.values()) node.destroy();
    this.nodes.clear(); this.entries.clear(); this.visuals.clear(); this.properties.clear(); this.contentKey = ''; this.controlsKey = ''; this.markers.destroyChildren();
    this.artwork.hide();
  }
  cancelGesture() {
    this.cancelling = true;
    try {
    this.stroke?.destroy(); this.stroke = null; this.points = []; this.selectionStart = null; this.selectionMoved = false; this.marquee.hide();
    const ids = this.draggedIds; this.dragLeader = null; this.draggedIds = [];
    for (const id of ids) { const node = this.nodes.get(id), element = this.p.scene.elements[id]; node?.stopDrag(); if (node && element) applyElementNodeProps(node, this.p.scene, id); }
    // Also remove Konva's pending (not yet dragging) native press registrations.
    for (const node of this.nodes.values()) node.draggable(false);
    this.guides.destroyChildren(); this.transformer.stopTransform();
    for (const node of this.transformer.nodes()) if (this.p.scene.elements[node.id()]) applyElementNodeProps(node as Konva.Group, this.p.scene, node.id());
    this.transformer.forceUpdate(); this.layer.batchDraw();
    } finally { this.cancelling = false; }
  }
  pointerDown(event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    if (!this.editable || ('button' in event.evt && event.evt.button !== 0)) return;
    this.cancelledTail = false;
    const point = this.pointer(); if (!point) return;
    if (this.p.drawing) {
      this.points = this.clamped(point); this.stroke = new Konva.Line({ points: this.points, stroke: this.p.drawing.color, strokeWidth: this.p.drawing.width, lineCap: 'round', lineJoin: 'round', listening: false }); this.layer.add(this.stroke);
    } else if (event.target === this.stage) { this.selectionStart = point; this.selectionMoved = false; }
  }
  clamped(point: ViewportPoint) { const size = effectivePageSize(this.p.scene, this.p.pageId); return [Math.max(0, Math.min(size.width, point.x)), Math.max(0, Math.min(size.height, point.y))]; }
  pointerMove() {
    if (!this.editable) return;
    const point = this.pointer(); if (!point) return;
    if (this.stroke) {
      const [x, y] = this.clamped(point); if (this.points.length >= 4000 || Math.hypot(x - this.points[this.points.length - 2], y - this.points[this.points.length - 1]) < 2 / this.p.camera.zoom) return;
      this.points.push(x, y); this.stroke.points(this.points); this.layer.batchDraw();
    } else if (this.selectionStart) {
      this.selectionMoved = Math.hypot(point.x - this.selectionStart.x, point.y - this.selectionStart.y) > 4 / this.p.camera.zoom;
      this.marquee.setAttrs({ x: Math.min(point.x, this.selectionStart.x), y: Math.min(point.y, this.selectionStart.y), width: Math.abs(point.x - this.selectionStart.x), height: Math.abs(point.y - this.selectionStart.y), visible: this.selectionMoved }); this.layer.batchDraw();
    }
  }
  finishStroke() {
    if (!this.stroke) return;
    this.stroke.destroy(); this.stroke = null; const points = this.points; this.points = [];
    if (this.editable && !this.cancelledTail && points.length >= 4) this.p.onDraw(points); this.layer.batchDraw();
  }
  pointerUp(event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) {
    this.finishStroke();
    if (!this.selectionStart) return; this.selectionStart = null;
    if (this.editable && this.selectionMoved) {
      const box = this.marquee.getClientRect({ relativeTo: this.layer });
      const ids = this.p.scene.pages[this.p.pageId].childIds.filter(id => { const node = this.nodes.get(id); return node?.visible() && Konva.Util.haveIntersection(box, node.getClientRect({ relativeTo: this.layer })); });
      this.p.onSelect(event.evt.shiftKey ? [...new Set([...this.p.selected, ...ids])] : ids);
    }
    this.marquee.hide(); this.layer.batchDraw();
  }
  bind(node: Konva.Group) {
    const id = node.id();
    node.on('click tap', event => {
      if (!this.editable || this.cancelledTail || this.p.drawing) return; event.cancelBubble = true;
      if (this.guardDoubleTap) { this.allowDoubleTap = this.lastFreshTap === id; this.lastFreshTap = id; }
      const target = this.target(id, event.evt.altKey), selected = this.p.selected;
      this.p.onSelect(event.evt.shiftKey ? selected.includes(target) ? selected.filter(value => value !== target) : [...selected, target] : [target]);
    });
    node.on('dblclick dbltap', event => {
      if (!this.editable || this.cancelledTail || this.p.drawing || this.guardDoubleTap && !this.allowDoubleTap) return; event.cancelBubble = true;
      const element = this.p.scene.elements[id]; if (element.type === 'text') this.p.onText(id); else if (element.type === 'image' && !this.entries.get(id)?.locked) this.p.onImage(id);
    });
    node.on('dragstart', event => {
      // Konva 10.3.1 keeps its last drag position across gestures. Undo and
      // rejected commits can restore this stable node elsewhere, so the next
      // gesture must not skip its first move to the previous drag's endpoint.
      node._lastPos = null;
      event.cancelBubble = true; if (!this.editable || this.dragLeader) return;
      this.dragLeader = id; this.draggedIds = this.roots(this.p.selected.includes(id) ? this.p.selected : [id]).filter(value => !this.entries.get(value)?.locked);
      if (!this.p.selected.includes(id)) this.p.onSelect([id]);
    });
    node.on('dragmove', event => {
      event.cancelBubble = true; if (!this.editable || this.dragLeader !== id) return;
      this.guides.destroyChildren(); const { scene, pageId, camera } = this.p, pageSize = effectivePageSize(scene, pageId);
      if (this.p.snap && !event.evt.altKey) {
        const box = node.getClientRect({ relativeTo: this.layer, skipShadow: true, skipStroke: true });
        const xs = [0, pageSize.width / 2, pageSize.width], ys = [0, pageSize.height / 2, pageSize.height];
        const dragged = new Set(this.draggedIds);
        for (const otherId of scene.pages[pageId].childIds) {
          if (dragged.has(otherId) || otherId === id) continue; const other = this.nodes.get(otherId); if (!other?.visible()) continue;
          const b = other.getClientRect({ relativeTo: this.layer, skipShadow: true, skipStroke: true }); xs.push(b.x, b.x + b.width / 2, b.x + b.width); ys.push(b.y, b.y + b.height / 2, b.y + b.height);
        }
        const nearest = (positions: number[], candidates: number[]) => { let delta = 6 / camera.zoom, target: number | null = null; for (const position of positions) for (const candidate of candidates) if (Math.abs(candidate - position) < Math.abs(delta)) { delta = candidate - position; target = candidate; } return { delta: target === null ? 0 : delta, target }; };
        const x = nearest([box.x, box.x + box.width / 2, box.x + box.width], xs), y = nearest([box.y, box.y + box.height / 2, box.y + box.height], ys);
        const local = this.translated(id, x.delta, y.delta), element = scene.elements[id]; node.x(node.x() + local[4] - element.transform[4]); node.y(node.y() + local[5] - element.transform[5]);
        if (x.target !== null) this.guides.add(new Konva.Line({ points: [x.target, 0, x.target, pageSize.height], stroke: this.accent, strokeWidth: 1 / camera.zoom, dash: [4 / camera.zoom, 4 / camera.zoom] }));
        if (y.target !== null) this.guides.add(new Konva.Line({ points: [0, y.target, pageSize.width, y.target], stroke: this.accent, strokeWidth: 1 / camera.zoom, dash: [4 / camera.zoom, 4 / camera.zoom] }));
      }
      const world = node.getAbsoluteTransform().getMatrix(), original = this.entries.get(id)!.world, point = screenToPage(camera, { x: world[4], y: world[5] });
      for (const otherId of this.draggedIds) if (otherId !== id) {
        const other = this.nodes.get(otherId); if (!other) continue;
        const t = this.translated(otherId, point.x - original[4], point.y - original[5]); other.position({ x: t[4], y: t[5] });
        // Join this gesture after applying its snapped delta. Otherwise the
        // Transformer's subsequent dragmove handler adds that delta a second time.
        if (!other.isDragging()) {
          // A single-move gesture can end before Konva's next pointer update.
          // Supply its ID now so that mouseup/touchend also ends this follower.
          const pointerId = 'changedTouches' in event.evt ? (event.evt as TouchEvent).changedTouches[0]?.identifier : this.stage.getPointersPositions()[0]?.id;
          other.startDrag({ ...event, pointerId });
        }
      }
      this.layer.batchDraw();
    });
    node.on('dragend', event => {
      event.cancelBubble = true; if (this.dragLeader !== id) return;
      const ids = this.draggedIds; this.draggedIds = []; this.dragLeader = null; this.guides.destroyChildren();
      let applied = false;
      try {
        const operations: PosterOperation[] = ids.map(elementId => ({ type: 'setTransform', elementId, transform: this.nodes.get(elementId)!.getTransform().getMatrix() as Transform }));
        applied = this.editable && !this.cancelling && !this.cancelledTail && this.p.onOperations(operations);
      } catch (reason) { this.p.onError(reason instanceof Error ? reason.message : String(reason)); }
      finally {
        if (!applied) for (const elementId of ids) { const group = this.nodes.get(elementId), element = this.p.scene.elements[elementId]; if (group && element) applyElementNodeProps(group, this.p.scene, elementId); }
        this.layer.batchDraw();
      }
    });
  }
  finishTransform() {
    const nodes = this.transformer.nodes(), operations: PosterOperation[] = [];
    let applied = false;
    try {
      if (!this.editable || this.cancelling || this.cancelledTail) return;
      for (const node of nodes) {
        const element = this.p.scene.elements[node.id()];
        if (element.type !== 'group') {
          const { width, height, scaleX, scaleY, resized, patch, richText, pathGeometry } = resizedElementStyle(element, node.scaleX(), node.scaleY(), { anchor: this.transformer.getActiveAnchor(), scaleText: nodes.length === 1 }); node.scale({ x: scaleX, y: scaleY });
          if (patch) operations.push({ type: 'updateStyle', elementId: node.id(), patch });
          if (richText) {
            operations.push({ type: 'setTextDefaultStyle', elementId: node.id(), patch: richText.defaultStyle }, ...richText.runs.map(run => ({ type: 'setTextRangeStyle' as const, elementId: node.id(), start: run.start, end: run.end, patch: run.style })), { type: 'setTextFlow', elementId: node.id(), flow: richText.flow });
          }
          if (pathGeometry) operations.push({ type: 'setPathGeometry', elementId: node.id(), geometry: pathGeometry });
          if (resized && element.type === 'image' && element.assetId && element.fit === 'cover') operations.push({ type: 'setCrop', elementId: node.id(), crop: centerCrop(this.p.scene.assets[element.assetId].width, this.p.scene.assets[element.assetId].height, width, height) });
        }
        operations.push({ type: 'setTransform', elementId: node.id(), transform: node.getTransform().getMatrix() as Transform });
      }
      applied = this.p.onOperations(operations);
    } catch (reason) { this.p.onError(String(reason instanceof Error ? reason.message : reason)); }
    finally { if (!applied) for (const node of nodes) { const element = this.p.scene.elements[node.id()]; if (element) applyElementNodeProps(node as Konva.Group, this.p.scene, node.id()); } this.layer.batchDraw(); }
  }
  dispose() {
    this.suspended = true; this.cancelGesture(); for (const remove of this.removers) remove();
    this.disposed = true; this.generation++; this.abort?.abort(); this.p.hitTest.current = null;
    this.stage.destroy(); this.nodes.clear(); this.lease?.release(); this.lease = undefined;
  }
}

export function PosterCanvas(p: CanvasProps) {
  const ref = useRef<HTMLDivElement>(null), controller = useRef<CanvasController | null>(null), latest = useRef(p); latest.current = p;
  const [state, setState] = useState({ loading: true, error: '' });
  useLayoutEffect(() => {
    const value = new CanvasController(ref.current!, latest.current, (loading, error) => setState(old => old.loading === loading && old.error === error ? old : { loading, error }));
    controller.current = value;
    return () => { controller.current = null; value.dispose(); };
  }, []);
  useLayoutEffect(() => {
    if (p.interaction) p.interaction.current = controller.current;
    return () => { if (p.interaction) p.interaction.current = null; };
  }, [p.interaction]);
  useLayoutEffect(() => { controller.current?.update(p); });
  return <><div ref={ref} className="poster-canvas" style={{ left: -p.camera.x, top: -p.camera.y, width: p.viewportSize.width, height: p.viewportSize.height }} aria-label="海报画布"/>{state.loading && <div role="status" className="canvas-loading">正在准备当前页资源…</div>}{state.error && <div role="alert" className="canvas-error">{state.error}<button onClick={() => { latest.current.onRetryResources?.(); controller.current?.update(latest.current, true); }}>重试加载</button></div>}</>;
}
