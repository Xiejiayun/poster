import { describe, expect, it } from 'vitest';
import { clampCameraZoom, fitCamera, MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM, movePinchCamera, pageToScreen, panCamera, screenToPage, startPinchCamera, zoomCameraAt, type Camera } from '../../packages/view-poster/src/viewport-camera.js';

describe('two-finger camera baseline', () => {
  it.each([.05, .283125, 1, 4])('preserves the midpoint page anchor while translating and scaling from zoom %s', zoom => {
    const camera = { x: -180, y: 27, zoom }, first = { x: 100, y: 90 }, second = { x: 200, y: 90 };
    const baseline = startPinchCamera(camera, first, second)!;
    const translated = movePinchCamera(baseline, { x: 130, y: 110 }, { x: 230, y: 110 });
    expect(translated).toEqual({ x: camera.x + 30, y: camera.y + 20, zoom });
    for (const distance of [0, 5, 200, 20000]) {
      const current = movePinchCamera(baseline, { x: 180 - distance / 2, y: 110 }, { x: 180 + distance / 2, y: 110 });
      expect(current.zoom).toBe(clampCameraZoom(zoom * distance / 100));
      const anchor = pageToScreen(current, baseline.anchor); expect(anchor.x).toBeCloseTo(180, 8); expect(anchor.y).toBeCloseTo(110, 8);
    }
    expect(baseline.camera).toEqual(camera);
  });
  it('waits for separated fingers and rejects invalid baselines rather than producing NaN', () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    expect(startPinchCamera(camera, { x: 1, y: 1 }, { x: 1.1, y: 1.1 })).toBeNull();
    expect(() => startPinchCamera(camera, { x: NaN, y: 0 }, { x: 10, y: 0 })).toThrow();
    expect(() => movePinchCamera({ camera, anchor: { x: 0, y: 0 }, distance: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toThrow();
  });
});

describe('viewport camera coordinate mapping', () => {
  it('maps viewport-local pixels to page coordinates and back without clipping off-page points', () => {
    const camera = { x: 120, y: -80, zoom: .5 };
    expect(screenToPage(camera, { x: 350, y: 170 })).toEqual({ x: 460, y: 500 });
    expect(pageToScreen(camera, { x: 460, y: 500 })).toEqual({ x: 350, y: 170 });
    expect(screenToPage(camera, { x: -30, y: -150 })).toEqual({ x: -300, y: -140 });
    expect(pageToScreen(camera, { x: -300, y: -140 })).toEqual({ x: -30, y: -150 });
  });

  it.each([
    { x: 0, y: 0, zoom: MIN_CAMERA_ZOOM },
    { x: -1832.625, y: 654.375, zoom: .731 },
    { x: 2284.75, y: -719.125, zoom: MAX_CAMERA_ZOOM },
  ])('round-trips fractional points through a camera at zoom $zoom', camera => {
    for (const point of [{ x: 0, y: 0 }, { x: -147.375, y: 215.625 }, { x: 4096, y: -6000 }, { x: .001, y: -.001 }]) {
      const result = screenToPage(camera, pageToScreen(camera, point));
      expect(result.x).toBeCloseTo(point.x, 8); expect(result.y).toBeCloseTo(point.y, 8);
    }
  });

  it('pans by screen pixels independently of zoom, retaining the original objects', () => {
    const delta = Object.freeze({ x: 50.25, y: -75.5 });
    for (const zoom of [.05, .5, 1, 4]) {
      const camera = Object.freeze({ x: -10, y: 20, zoom });
      const moved = panCamera(camera, delta);
      expect(moved).toEqual({ x: 40.25, y: -55.5, zoom });
      expect(panCamera(moved, { x: -delta.x, y: -delta.y })).toEqual(camera);
      const before = pageToScreen(camera, { x: 500, y: 300 }), after = pageToScreen(moved, { x: 500, y: 300 });
      expect(after.x - before.x).toBe(delta.x); expect(after.y - before.y).toBe(delta.y);
    }
  });
});

describe('anchored continuous zoom', () => {
  it.each([.05, .07, .731, 1.3333, 4, 50, 0, -1])('preserves the page point under the cursor when requesting zoom %s', nextZoom => {
    const camera = Object.freeze({ x: -182.25, y: 219.125, zoom: .43 }), anchor = Object.freeze({ x: 615.5, y: 333.75 });
    const pagePoint = screenToPage(camera, anchor), changed = zoomCameraAt(camera, anchor, nextZoom);
    expect(changed.zoom).toBe(clampCameraZoom(nextZoom));
    const after = pageToScreen(changed, pagePoint);
    expect(after.x).toBeCloseTo(anchor.x, 9); expect(after.y).toBeCloseTo(anchor.y, 9);
    const restored = zoomCameraAt(changed, anchor, camera.zoom);
    expect(restored.x).toBeCloseTo(camera.x, 8); expect(restored.y).toBeCloseTo(camera.y, 8);
    expect(restored.zoom).toBe(camera.zoom);
  });

  it('clamps without drifting when continuing a gesture beyond a zoom boundary', () => {
    const anchor = { x: -135, y: 1090 };
    const lower = zoomCameraAt({ x: 30, y: 70, zoom: .5 }, anchor, 0);
    const upper = zoomCameraAt({ x: 30, y: 70, zoom: .5 }, anchor, 10);
    expect(zoomCameraAt(lower, anchor, -20)).toEqual(lower);
    expect(zoomCameraAt(upper, anchor, 100)).toEqual(upper);
    expect(zoomCameraAt(lower, anchor, .05)).not.toBe(lower);
  });

  it('retains a stable cursor anchor over many small wheel-like scale steps', () => {
    const anchor = { x: 281.5, y: 174.25 };
    let camera: Camera = { x: -190, y: 217, zoom: .41 };
    const pagePoint = screenToPage(camera, anchor), initial = { ...camera };
    for (let index = 0; index < 150; index++) camera = zoomCameraAt(camera, anchor, camera.zoom * 1.003);
    for (let index = 0; index < 150; index++) camera = zoomCameraAt(camera, anchor, camera.zoom / 1.003);
    const finalAnchor = pageToScreen(camera, pagePoint);
    expect(finalAnchor.x).toBeCloseTo(anchor.x, 8); expect(finalAnchor.y).toBeCloseTo(anchor.y, 8);
    expect(camera.x).toBeCloseTo(initial.x, 8); expect(camera.y).toBeCloseTo(initial.y, 8); expect(camera.zoom).toBeCloseTo(initial.zoom, 12);
  });
});

describe('fit artboard to viewport', () => {
  it('fits a portrait page with the requested margins and centers both axes', () => {
    const viewport = Object.freeze({ width: 900, height: 700 }), page = Object.freeze({ width: 1080, height: 1440 });
    const camera = fitCamera(viewport, page, { padding: 40 });
    expect(camera.zoom).toBeCloseTo(620 / 1440);
    const topLeft = pageToScreen(camera, { x: 0, y: 0 }), bottomRight = pageToScreen(camera, { x: page.width, y: page.height });
    expect(topLeft.y).toBeCloseTo(40); expect(viewport.height - bottomRight.y).toBeCloseTo(40);
    expect(topLeft.x).toBeGreaterThan(40); expect(viewport.width - bottomRight.x).toBeCloseTo(topLeft.x);
    expect(pageToScreen(camera, { x: page.width / 2, y: page.height / 2 })).toEqual({ x: viewport.width / 2, y: viewport.height / 2 });
  });

  it('fits landscape and square pages, with a default 32 pixel inset and no automatic enlargement', () => {
    expect(fitCamera({ width: 1000, height: 800 }, { width: 1800, height: 600 })).toEqual({ x: 32, y: 244, zoom: .52 });
    expect(fitCamera({ width: 800, height: 800 }, { width: 400, height: 400 })).toEqual({ x: 200, y: 200, zoom: 1 });
    expect(fitCamera({ width: 800, height: 800 }, { width: 400, height: 400 }, { maxZoom: 4 })).toEqual({ x: 32, y: 32, zoom: 1.84 });
  });

  it('supports zero padding and a configurable fit ceiling within the global zoom range', () => {
    expect(fitCamera({ width: 1200, height: 800 }, { width: 300, height: 200 }, { padding: 0, maxZoom: 20 })).toEqual({ x: 0, y: 0, zoom: 4 });
    expect(fitCamera({ width: 1200, height: 800 }, { width: 300, height: 200 }, { padding: 0, maxZoom: .5 })).toEqual({ x: 525, y: 350, zoom: .5 });
  });

  it('keeps tiny viewports finite and centered when minimum zoom cannot honor the requested inset', () => {
    const viewport = { width: 80, height: 60 }, page = { width: 4096, height: 4096 };
    for (const padding of [32, 1000]) {
      const camera = fitCamera(viewport, page, { padding });
      expect(camera.zoom).toBe(MIN_CAMERA_ZOOM);
      expect(pageToScreen(camera, { x: 2048, y: 2048 })).toEqual({ x: 40, y: 30 });
      expect(Number.isFinite(camera.x) && Number.isFinite(camera.y)).toBe(true);
    }
  });
});

describe('camera numeric boundaries', () => {
  it('rejects non-finite zoom, positions, pointer coordinates and movement', () => {
    const valid = { x: 10, y: 20, zoom: .5 };
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(() => clampCameraZoom(value)).toThrow(/有限/);
      expect(() => screenToPage({ ...valid, x: value }, { x: 0, y: 0 })).toThrow(/有限/);
      expect(() => pageToScreen(valid, { x: 0, y: value })).toThrow(/有限/);
      expect(() => panCamera(valid, { x: value, y: 0 })).toThrow(/有限/);
      expect(() => zoomCameraAt(valid, { x: value, y: 0 }, 1)).toThrow(/有限/);
      expect(() => zoomCameraAt(valid, { x: 0, y: 0 }, value)).toThrow(/有限/);
      expect(() => fitCamera({ width: 800, height: 600 }, { width: 400, height: 300 }, { padding: value })).toThrow(/有限/);
    }
  });

  it('rejects invalid existing camera zoom instead of silently changing coordinate interpretation', () => {
    for (const zoom of [0, -.1, .049, 4.01, NaN]) {
      const camera = { x: 0, y: 0, zoom };
      expect(() => screenToPage(camera, { x: 1, y: 2 })).toThrow();
      expect(() => pageToScreen(camera, { x: 1, y: 2 })).toThrow();
      expect(() => panCamera(camera, { x: 1, y: 2 })).toThrow();
      expect(() => zoomCameraAt(camera, { x: 1, y: 2 }, 1)).toThrow();
    }
  });

  it('rejects invalid viewport/page sizes and negative margins', () => {
    const valid = { width: 800, height: 600 };
    for (const width of [0, -1, NaN, Infinity]) {
      expect(() => fitCamera({ width, height: 600 }, valid)).toThrow();
      expect(() => fitCamera(valid, { width, height: 600 })).toThrow();
    }
    expect(() => fitCamera(valid, valid, { padding: -1 })).toThrow(/不能为负/);
    expect(() => fitCamera(valid, valid, { maxZoom: Infinity })).toThrow(/有限/);
  });

  it('rejects arithmetic overflow instead of returning a non-finite camera or coordinate', () => {
    const huge = Number.MAX_VALUE;
    expect(() => panCamera({ x: huge, y: 0, zoom: 1 }, { x: huge, y: 0 })).toThrow(/有限/);
    expect(() => pageToScreen({ x: 0, y: 0, zoom: 4 }, { x: huge, y: 0 })).toThrow(/有限/);
    expect(() => screenToPage({ x: -huge, y: 0, zoom: .05 }, { x: huge, y: 0 })).toThrow(/有限/);
    expect(() => zoomCameraAt({ x: 0, y: 0, zoom: .05 }, { x: huge, y: 0 }, 4)).toThrow(/有限/);
  });
});
