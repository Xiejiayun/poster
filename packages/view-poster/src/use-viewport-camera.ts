import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { fitCamera, movePinchCamera, panCamera, screenToPage, startPinchCamera, zoomCameraAt, type Camera, type PinchCameraGesture, type ViewportPoint, type ViewportSize } from './viewport-camera.js';
import type { CanvasInteractionHandle } from './canvas-interaction.js';
import { isNativeInteractive, ownsWorkspaceKeyboard } from './editor-keyboard.js';

type Contact = { type: string; point: ViewportPoint };
type Owner = { kind: 'delegated'; id: number } | { kind: 'pan'; id: number; point: ViewportPoint } | { kind: 'pinch'; ids: [number, number]; baseline: PinchCameraGesture | null } | { kind: 'draining' };
export interface ViewportCameraOptions { interaction: RefObject<CanvasInteractionHandle | null>; scope: unknown }

/** Navigation belongs to the view, never to the document or its undo history. */
export function useViewportCamera(page: ViewportSize, blocked: boolean, presentation: boolean, hitsCanvasControl: (point: ViewportPoint) => boolean, options?: ViewportCameraOptions) {
  const viewport = useRef<HTMLDivElement>(null);
  const [camera, renderCamera] = useState<Camera>({ x: 0, y: 0, zoom: .42 }), cameraRef = useRef(camera);
  const [size, setSize] = useState<ViewportSize>({ width: 1, height: 1 });
  const [hand, renderHand] = useState(false), [space, setSpace] = useState(false), [panning, setPanning] = useState(false);
  const handRef = useRef(false), spaceRef = useRef(false), contacts = useRef(new Map<number, Contact>()), owner = useRef<Owner | null>(null), captures = useRef(new Set<number>());
  const latest = useRef({ blocked, options }); latest.current = { blocked, options };
  const handle = () => latest.current.options?.interaction.current;
  const update = (next: Camera) => { cameraRef.current = next; renderCamera(next); };
  const setHand: Dispatch<SetStateAction<boolean>> = value => { const next = typeof value === 'function' ? value(handRef.current) : value; handRef.current = next; renderHand(next); };
  const fit = () => {
    const node = viewport.current;
    if (node && node.clientWidth > 0 && node.clientHeight > 0) update(fitCamera({ width: node.clientWidth, height: node.clientHeight }, page, { padding: presentation ? 40 : 32 }));
  };
  const setZoom = (value: number | ((zoom: number) => number)) => {
    const node = viewport.current; if (!node || latest.current.blocked || owner.current) return;
    const current = cameraRef.current;
    update(zoomCameraAt(current, { x: node.clientWidth / 2, y: node.clientHeight / 2 }, typeof value === 'function' ? value(current.zoom) : value));
  };
  const releaseCapture = (id: number) => {
    // Clear first: releasePointerCapture can synchronously dispatch lostcapture.
    captures.current.delete(id);
    if (viewport.current?.hasPointerCapture(id)) viewport.current.releasePointerCapture(id);
  };
  const capture = (id: number) => {
    try { viewport.current?.setPointerCapture(id); captures.current.add(id); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
  };
  const drain = () => { handle()?.suspend(); owner.current = contacts.current.size ? { kind: 'draining' } : null; setPanning(false); };
  const cancel = (forget = false) => {
    handle()?.cancel(); drain();
    if (forget) { contacts.current.clear(); owner.current = null; }
    for (const id of [...captures.current]) releaseCapture(id);
    if (!contacts.current.size) handle()?.resume();
  };
  useLayoutEffect(() => { cancel(); spaceRef.current = false; setSpace(false); }, [blocked, options?.scope]);
  useEffect(() => {
    const node = viewport.current; if (!node) return;
    let previous: ViewportSize | null = null;
    const resize = () => {
      const next = { width: node.clientWidth, height: node.clientHeight }; if (!next.width || !next.height) return;
      setSize(next);
      if (previous) update(panCamera(cameraRef.current, { x: (next.width - previous.width) / 2, y: (next.height - previous.height) / 2 }));
      else fit();
      previous = next;
    };
    const observer = new ResizeObserver(resize); observer.observe(node); resize();
    return () => observer.disconnect();
  }, [page.width, page.height, presentation]);
  useEffect(() => {
    const node = viewport.current; if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (isNativeInteractive(event.target)) return;
      event.preventDefault(); if (latest.current.blocked || contacts.current.size) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
      const dx = event.deltaX * unit, dy = event.deltaY * unit, current = cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const bounds = node.getBoundingClientRect();
        update(zoomCameraAt(current, { x: event.clientX - bounds.x, y: event.clientY - bounds.y }, current.zoom * Math.exp(-Math.max(-1000, Math.min(1000, dy)) * .002)));
      } else update(panCamera(current, { x: event.shiftKey && !dx ? -dy : -dx, y: event.shiftKey && !dx ? 0 : -dy }));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, []);
  const endPointer = (event: Pick<PointerEvent, 'pointerId' | 'type'>) => {
    if (!contacts.current.has(event.pointerId)) return;
    const current = owner.current;
    if (event.type === 'pointercancel') cancel();
    contacts.current.delete(event.pointerId);
    if (current?.kind === 'pinch' || current?.kind === 'draining' || event.type === 'pointercancel') drain();
    else if (current && 'id' in current && current.id === event.pointerId) { owner.current = contacts.current.size ? { kind: 'draining' } : null; setPanning(false); }
    releaseCapture(event.pointerId);
    if (!contacts.current.size) { owner.current = null; setPanning(false); handle()?.resume(); }
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (latest.current.blocked || !ownsWorkspaceKeyboard(event, viewport.current) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === 'Space') { event.preventDefault(); spaceRef.current = true; setSpace(true); }
      if (event.key.toLowerCase() === 'h' && !event.repeat) { event.preventDefault(); setHand(value => !value); }
      if (event.key === 'Escape' && (owner.current || handRef.current || spaceRef.current)) { event.preventDefault(); setHand(false); spaceRef.current = false; setSpace(false); cancel(); }
      if (handRef.current && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault(); const amount = event.shiftKey ? 100 : 30;
        update(panCamera(cameraRef.current, { x: event.key === 'ArrowLeft' ? amount : event.key === 'ArrowRight' ? -amount : 0, y: event.key === 'ArrowUp' ? amount : event.key === 'ArrowDown' ? -amount : 0 }));
      }
    };
    const keyup = (event: KeyboardEvent) => { if (event.code === 'Space') { spaceRef.current = false; setSpace(false); } };
    const blur = () => { spaceRef.current = false; setSpace(false); cancel(true); };
    const hidden = () => { if (document.hidden) blur(); };
    const touchCancel = () => cancel(true);
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur);
    window.addEventListener('pointerup', endPointer, true); window.addEventListener('pointercancel', endPointer, true); window.addEventListener('touchcancel', touchCancel, true); document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur);
      window.removeEventListener('pointerup', endPointer, true); window.removeEventListener('pointercancel', endPointer, true); window.removeEventListener('touchcancel', touchCancel, true); document.removeEventListener('visibilitychange', hidden);
      cancel(true);
    };
  }, []);
  const local = (event: ReactPointerEvent<HTMLDivElement>) => { const bounds = event.currentTarget.getBoundingClientRect(); return { x: event.clientX - bounds.x, y: event.clientY - bounds.y }; };
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (latest.current.blocked || isNativeInteractive(event.target) || (event.button !== 0 && event.button !== 1)) return;
    const screenPoint = local(event), type = event.pointerType || 'mouse';
    handle()?.setPointerType(type === 'touch' || type === 'pen' ? type : 'mouse');
    contacts.current.set(event.pointerId, { type, point: screenPoint });
    if (owner.current) {
      const touches = [...contacts.current].filter(([, contact]) => contact.type === 'touch');
      if (owner.current.kind !== 'draining' && touches.length === 2 && contacts.current.size === 2) {
        // Suspend cancels previews in this same event, before touchstart reaches Konva.
        handle()?.suspend();
        const [[firstId, first], [secondId, second]] = touches;
        owner.current = { kind: 'pinch', ids: [firstId, secondId], baseline: startPinchCamera(cameraRef.current, first.point, second.point) };
        capture(firstId); capture(secondId); setPanning(true);
      } else drain();
      event.preventDefault(); event.stopPropagation(); return;
    }
    viewport.current?.focus({ preventScroll: true });
    const point = screenToPage(cameraRef.current, screenPoint);
    const outside = point.x < 0 || point.y < 0 || point.x > page.width || point.y > page.height;
    // Hit testing precedes suspend, because selection handles can be off-page.
    if (event.button !== 1 && !(event.button === 0 && (spaceRef.current || handRef.current || (outside && !hitsCanvasControl(screenPoint))))) {
      owner.current = { kind: 'delegated', id: event.pointerId }; return;
    }
    handle()?.suspend(); event.preventDefault(); event.stopPropagation();
    owner.current = { kind: 'pan', id: event.pointerId, point: screenPoint }; capture(event.pointerId); setPanning(true);
  };
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const contact = contacts.current.get(event.pointerId), current = owner.current; if (!contact || !current) return;
    const point = local(event); contact.point = point;
    if (current.kind === 'delegated') return;
    event.preventDefault(); event.stopPropagation();
    if (current.kind === 'pan' && current.id === event.pointerId) { update(panCamera(cameraRef.current, { x: point.x - current.point.x, y: point.y - current.point.y })); current.point = point; }
    if (current.kind === 'pinch') {
      const first = contacts.current.get(current.ids[0])!, second = contacts.current.get(current.ids[1])!;
      if (!current.baseline) current.baseline = startPinchCamera(cameraRef.current, first.point, second.point);
      else update(movePinchCamera(current.baseline, first.point, second.point));
    }
  };
  return { viewport, camera, size, hand, setHand, panning, navigating: hand || space || panning, fit, setZoom,
    events: { onPointerDownCapture: pointerDown, onPointerMoveCapture: pointerMove,
      onPointerUpCapture: (event: ReactPointerEvent<HTMLDivElement>) => endPointer(event), onPointerCancelCapture: (event: ReactPointerEvent<HTMLDivElement>) => endPointer(event),
      onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
        const delegated = owner.current?.kind === 'delegated' && owner.current.id === event.pointerId;
        if (captures.current.has(event.pointerId) || delegated && contacts.current.has(event.pointerId)) cancel();
      },
      // Do not swallow end events: Konva needs them to clean up its native drag state.
      onMouseDownCapture: (event: React.MouseEvent) => { if (owner.current && owner.current.kind !== 'delegated' || handRef.current || spaceRef.current || latest.current.blocked) { event.preventDefault(); event.stopPropagation(); } },
      onTouchStartCapture: (event: React.TouchEvent) => { if (owner.current && owner.current.kind !== 'delegated' || latest.current.blocked) event.stopPropagation(); },
    } };
}
