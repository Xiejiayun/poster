import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { fitCamera, panCamera, screenToPage, zoomCameraAt, type Camera, type ViewportPoint, type ViewportSize } from './viewport-camera.js';

function isInput(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('input,textarea,select,[contenteditable=true],[role=dialog]');
}

/** Navigation belongs to the view, never to the document or its undo history. */
export function useViewportCamera(page: ViewportSize, blocked: boolean, presentation: boolean, hitsCanvasControl: (point: ViewportPoint) => boolean) {
  const viewport = useRef<HTMLDivElement>(null);
  const [camera, renderCamera] = useState<Camera>({ x: 0, y: 0, zoom: .42 });
  const cameraRef = useRef(camera);
  const [size, setSize] = useState<ViewportSize>({ width: 1, height: 1 });
  const [hand, setHand] = useState(false), [space, setSpace] = useState(false), [panning, setPanning] = useState(false);
  const spaceRef = useRef(false);
  const activePointer = useRef<number | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const update = (next: Camera) => { cameraRef.current = next; renderCamera(next); };
  const fit = () => {
    const node = viewport.current;
    if (node && node.clientWidth > 0 && node.clientHeight > 0) update(fitCamera({ width: node.clientWidth, height: node.clientHeight }, page, { padding: presentation ? 40 : 32 }));
  };
  const setZoom = (value: number | ((zoom: number) => number)) => {
    const node = viewport.current; if (!node) return;
    const current = cameraRef.current;
    update(zoomCameraAt(current, { x: node.clientWidth / 2, y: node.clientHeight / 2 }, typeof value === 'function' ? value(current.zoom) : value));
  };
  const release = () => {
    const pointerId = drag.current?.pointerId; drag.current = null; setPanning(false);
    if (pointerId !== undefined && viewport.current?.hasPointerCapture(pointerId)) viewport.current.releasePointerCapture(pointerId);
  };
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
      if (isInput(event.target)) return;
      event.preventDefault(); if (blocked || activePointer.current !== null) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
      const dx = event.deltaX * unit, dy = event.deltaY * unit, current = cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const bounds = node.getBoundingClientRect();
        update(zoomCameraAt(current, { x: event.clientX - bounds.x, y: event.clientY - bounds.y }, current.zoom * Math.exp(-Math.max(-1000, Math.min(1000, dy)) * .002)));
      } else update(panCamera(current, { x: event.shiftKey && !dx ? -dy : -dx, y: event.shiftKey && !dx ? 0 : -dy }));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [blocked]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (blocked || event.isComposing || isInput(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === 'Space') { event.preventDefault(); spaceRef.current = true; setSpace(true); }
      if (event.key.toLowerCase() === 'h' && !event.repeat) { event.preventDefault(); setHand(value => !value); }
      if (event.key === 'Escape') { setHand(false); release(); }
    };
    const keyup = (event: KeyboardEvent) => { if (event.code === 'Space') { spaceRef.current = false; setSpace(false); } };
    const blur = () => { spaceRef.current = false; activePointer.current = null; setSpace(false); release(); };
    const endPointer = (event: PointerEvent) => { if (activePointer.current === event.pointerId) activePointer.current = null; if (drag.current?.pointerId === event.pointerId) release(); };
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur);
    window.addEventListener('pointerup', endPointer); window.addEventListener('pointercancel', endPointer);
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur); window.removeEventListener('pointerup', endPointer); window.removeEventListener('pointercancel', endPointer); };
  }, [blocked]);
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (blocked || drag.current || isInput(event.target)) return;
    activePointer.current = event.pointerId;
    const bounds = event.currentTarget.getBoundingClientRect();
    const screenPoint = { x: event.clientX - bounds.x, y: event.clientY - bounds.y };
    const point = screenToPage(cameraRef.current, screenPoint);
    const outside = point.x < 0 || point.y < 0 || point.x > page.width || point.y > page.height;
    // Handles deliberately extend outside the artboard. Only empty workspace starts an implicit pan.
    if (event.button !== 1 && !(event.button === 0 && (spaceRef.current || hand || (outside && !hitsCanvasControl(screenPoint))))) return;
    event.preventDefault(); event.stopPropagation();
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId); setPanning(true);
  };
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current; if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation();
    update(panCamera(cameraRef.current, { x: event.clientX - current.x, y: event.clientY - current.y }));
    drag.current = { ...current, x: event.clientX, y: event.clientY };
  };
  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointer.current === event.pointerId) activePointer.current = null;
    if (drag.current?.pointerId !== event.pointerId) return;
    event.preventDefault(); event.stopPropagation(); release();
  };
  return { viewport, camera, size, hand, setHand, panning, navigating: hand || space || panning, fit, setZoom,
    events: { onPointerDownCapture: pointerDown, onPointerMoveCapture: pointerMove, onPointerUpCapture: pointerUp, onPointerCancelCapture: pointerUp,
      onLostPointerCapture: release,
      // Konva also listens to compatibility mouse/touch events. A captured pan must not start an element drag.
      onMouseDownCapture: (event: React.MouseEvent) => { if (drag.current || hand || spaceRef.current) { event.preventDefault(); event.stopPropagation(); } },
      onTouchStartCapture: (event: React.TouchEvent) => { if (drag.current) event.stopPropagation(); },
    } };
}
