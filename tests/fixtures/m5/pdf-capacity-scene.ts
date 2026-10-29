import { assertPosterScene, createPosterPage, elementBaseV4, initialPosterScene, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';

// Frozen after one minimal encoder probe, before integration acceptance. Do not
// vary seed, dimensions, quality, counts or production limits to make a run pass.
export const M5_CAPACITY_FIXTURE = Object.freeze({ seed: 0x5EEDC0DE, width: 1280, height: 960, pageCount: 12, singletonImages: 5, quality: 1,
  pngBytes: 3_687_983, pngSha256: 'd28e35d7b07fe21f6015bebc9ec37b6dd6a26e329c20612b86beacf14d080c66' });

export function m5CapacityScene(singleton = false): PosterDraftSceneV4 {
  const fixture = M5_CAPACITY_FIXTURE, scene = initialPosterScene(4);
  scene.pages = {}; scene.pageOrder = []; scene.elements = {};
  scene.assets.noise = { mediaType: 'image/png', width: fixture.width, height: fixture.height, byteLength: fixture.pngBytes };
  for (let index = 0; index < (singleton ? 1 : fixture.pageCount); index++) {
    const id = `capacity-${index + 1}`, childIds: string[] = [];
    for (let image = 0; image < (singleton ? fixture.singletonImages : 1); image++) {
      const elementId = `${id}-photo-${image + 1}`;
      childIds.push(elementId);
      scene.elements[elementId] = { ...elementBaseV4(elementId, singleton ? 60 : 256, singleton ? 45 : 192,
        singleton ? 5 + image * 62 : 16, 16), type: 'image', assetId: 'noise', fit: 'contain', mask: 'rect',
        crop: { x: 0, y: 0, width: 1, height: 1 } };
    }
    // Unique physical widths let an independent reader prove page order, even
    // though every page deliberately reuses exactly the same high-entropy asset.
    scene.pages[id] = createPosterPage(4, { name: id, background: '#ffffff', childIds, size: { width: 320 + index, height: 240 } });
    scene.pageOrder.push(id);
  }
  assertPosterScene(scene); return scene;
}
