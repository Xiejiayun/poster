import { assertPosterScene, createPosterPage, elementBaseV4, initialPosterScene, type PosterDraftSceneV4 } from '@unidocs/doctype-poster';

// Frozen after one minimal encoder probe, before integration acceptance. Do not
// vary seed, dimensions, quality, counts or production limits to make a run pass.
export const M5_CAPACITY_FIXTURE = Object.freeze({ seed: 0x5EEDC0DE, width: 1280, height: 960, pageCount: 12, singletonImages: 5, quality: 1,
  pngBytes: 3_687_983, pngSha256: 'd28e35d7b07fe21f6015bebc9ec37b6dd6a26e329c20612b86beacf14d080c66' });

// Separate from the frozen opaque/JPEG baseline. One black alpha-128 pixel
// forces every photo through RGB+SMask; the other seeded RGB pixels stay opaque.
// rgbCompressedBytes uses fflate 0.8.2, level 6 / mem 4, in 17-row chunks,
// matching PdfPageWriter.addRgbImageRows. Five RGB streams alone exceed 16 MiB.
export const M5_LOSSLESS_CAPACITY_FIXTURE = Object.freeze({ assetId: 'noise-lossless', seed: 0x5EEDC0DE, width: 1280, height: 960, pageCount: 1, singletonImages: 5, quality: 1,
  pngBytes: 4_916_973, pngSha256: '6a6d554556d9f059f90b2cfe6048392d07bdbb66a729b39d8f89b509d3f1bd53', rgbCompressedBytes: 3_692_307 });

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

/** The original singleton geometry with the independent lossless PNG asset. */
export function m5LosslessCapacityScene(): PosterDraftSceneV4 {
  const fixture = M5_LOSSLESS_CAPACITY_FIXTURE, scene = m5CapacityScene(true);
  // Asset IDs identify immutable bytes across imports into the same document.
  delete scene.assets.noise;
  scene.assets[fixture.assetId] = { mediaType: 'image/png', width: fixture.width, height: fixture.height, byteLength: fixture.pngBytes };
  for (const element of Object.values(scene.elements)) if (element.type === 'image') element.assetId = fixture.assetId;
  assertPosterScene(scene); return scene;
}
