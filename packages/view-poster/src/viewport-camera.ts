/** Camera translation is measured in viewport-local CSS pixels, independently of zoom. */
export interface Camera { x: number; y: number; zoom: number }
export interface ViewportPoint { x: number; y: number }
export interface ViewportSize { width: number; height: number }
export interface CameraFitOptions { padding?: number; maxZoom?: number }

export const MIN_CAMERA_ZOOM = .05;
export const MAX_CAMERA_ZOOM = 4;

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${label}必须是有限数值`);
  return value;
}
function point(value: ViewportPoint, label: string): ViewportPoint {
  return { x: finite(value.x, `${label}.x`), y: finite(value.y, `${label}.y`) };
}
function checkedCamera(camera: Camera): void {
  point(camera, '相机位置'); finite(camera.zoom, '相机缩放');
  if (camera.zoom < MIN_CAMERA_ZOOM || camera.zoom > MAX_CAMERA_ZOOM) throw new RangeError('相机缩放必须介于 5% 和 400%');
}
function checkedSize(size: ViewportSize, label: string): void {
  finite(size.width, `${label}宽度`); finite(size.height, `${label}高度`);
  if (size.width <= 0 || size.height <= 0) throw new RangeError(`${label}尺寸必须大于零`);
}

/** Clamp a requested zoom. Invalid existing cameras are rejected by the other helpers. */
export function clampCameraZoom(zoom: number): number {
  return Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, finite(zoom, '请求缩放')));
}

/** Subtract the viewport's client rect from browser client coordinates before calling. */
export function screenToPage(camera: Camera, screen: ViewportPoint): ViewportPoint {
  checkedCamera(camera); point(screen, '屏幕坐标');
  return point({ x: (screen.x - camera.x) / camera.zoom, y: (screen.y - camera.y) / camera.zoom }, '画板坐标');
}

/** Coordinates outside the fixed artboard remain valid in the surrounding workspace. */
export function pageToScreen(camera: Camera, page: ViewportPoint): ViewportPoint {
  checkedCamera(camera); point(page, '画板坐标');
  return point({ x: camera.x + page.x * camera.zoom, y: camera.y + page.y * camera.zoom }, '屏幕坐标');
}

export function panCamera(camera: Camera, delta: ViewportPoint): Camera {
  checkedCamera(camera); point(delta, '平移距离');
  return { ...point({ x: camera.x + delta.x, y: camera.y + delta.y }, '相机位置'), zoom: camera.zoom };
}

/** Preserve the page coordinate beneath the cursor, including at either zoom limit. */
export function zoomCameraAt(camera: Camera, screenAnchor: ViewportPoint, nextZoom: number): Camera {
  checkedCamera(camera); point(screenAnchor, '缩放锚点');
  const zoom = clampCameraZoom(nextZoom);
  if (zoom === camera.zoom) return { ...camera };
  const anchor = screenToPage(camera, screenAnchor);
  return { ...point({ x: screenAnchor.x - anchor.x * zoom, y: screenAnchor.y - anchor.y * zoom }, '相机位置'), zoom };
}

export interface PinchCameraGesture { camera: Camera; anchor: ViewportPoint; distance: number }

/** Use one immutable baseline for a whole pinch, including translation at the
 * zoom limits. Nearly coincident fingers wait for a usable baseline. */
export function startPinchCamera(camera: Camera, first: ViewportPoint, second: ViewportPoint): PinchCameraGesture | null {
  checkedCamera(camera); point(first, '第一触点'); point(second, '第二触点');
  const distance = finite(Math.hypot(second.x - first.x, second.y - first.y), '触点距离');
  if (distance < 2) return null;
  return { camera: { ...camera }, anchor: screenToPage(camera, { x: first.x / 2 + second.x / 2, y: first.y / 2 + second.y / 2 }), distance };
}

export function movePinchCamera(gesture: PinchCameraGesture, first: ViewportPoint, second: ViewportPoint): Camera {
  checkedCamera(gesture.camera); point(gesture.anchor, '缩放锚点'); point(first, '第一触点'); point(second, '第二触点');
  if (!Number.isFinite(gesture.distance) || gesture.distance < 2) throw new RangeError('初始触点距离必须至少为 2 像素');
  const distance = finite(Math.hypot(second.x - first.x, second.y - first.y), '触点距离');
  const zoom = clampCameraZoom(gesture.camera.zoom * distance / gesture.distance);
  return { ...point({ x: first.x / 2 + second.x / 2 - gesture.anchor.x * zoom, y: first.y / 2 + second.y / 2 - gesture.anchor.y * zoom }, '相机位置'), zoom };
}

/** Center the fixed artboard. On tiny viewports the 5% minimum takes priority over padding. */
export function fitCamera(viewport: ViewportSize, page: ViewportSize, options: CameraFitOptions = {}): Camera {
  checkedSize(viewport, '视口'); checkedSize(page, '画板');
  const padding = finite(options.padding ?? 32, '适配边距'), maxZoom = clampCameraZoom(options.maxZoom ?? 1);
  if (padding < 0) throw new RangeError('适配边距不能为负数');
  const availableWidth = Math.max(0, viewport.width - padding * 2), availableHeight = Math.max(0, viewport.height - padding * 2);
  const zoom = clampCameraZoom(Math.min(availableWidth / page.width, availableHeight / page.height, maxZoom));
  return { ...point({ x: (viewport.width - page.width * zoom) / 2, y: (viewport.height - page.height * zoom) / 2 }, '相机位置'), zoom };
}
