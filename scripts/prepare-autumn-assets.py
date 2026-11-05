"""Rebuild the autumn WebP derivatives. Requires Pillow 12.3.0 / libwebp 1.6.0.

This is an authoring tool only; normal builds consume the pinned image bytes.
It does not call an image-generation service or change any other collection.
"""
import hashlib
import json
from pathlib import Path
from PIL import Image, features, __version__ as pillow_version

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'design-assets/autumn-market-v1'
DESTINATION = ROOT / 'packages/view-poster/assets/photos'
MAX_EDGES = {'pumpkin':768,'pear':512,'apple':448,'coffee-cup':640,'croissant':640,
             'ginkgo':768,'wildflowers':768,'gingham-bow':448,'washi-tape':512,'torn-paper':768}
COLLECTION = 'autumn-market-v1'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')


def main():
    if pillow_version != '12.3.0' or features.version_module('webp') != '1.6.0':
        raise RuntimeError('Use Pillow 12.3.0 with libwebp 1.6.0 to reproduce the pinned derivatives')
    sources = json.loads((SOURCE / 'source-manifest.json').read_text(encoding='utf-8'))
    manifest_path = DESTINATION / 'manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    rows, provenance = [], []
    for source in sources['assets']:
        short_id = source['id']
        if short_id not in MAX_EDGES or source['file'] != f'elements/{short_id}.png':
            raise ValueError('Unexpected source asset')
        source_path = SOURCE / source['file']
        data = source_path.read_bytes()
        if sha(data) != source['sha256'] or len(data) != source['byteLength']:
            raise ValueError(f'Source identity changed: {short_id}')
        image = Image.open(source_path).convert('RGBA')
        image.thumbnail((MAX_EDGES[short_id], MAX_EDGES[short_id]), Image.Resampling.LANCZOS)
        asset_id = f'autumn-market-{short_id}'
        filename = f'{asset_id}.webp'
        target = DESTINATION / filename
        image.save(target, 'WEBP', quality=80, method=6, exact=True)
        decoded = Image.open(target).convert('RGBA')
        if decoded.getchannel('A').tobytes() != image.getchannel('A').tobytes():
            raise ValueError(f'WebP encoder changed alpha: {short_id}')
        alpha = decoded.getchannel('A')
        if not alpha.getbbox() or alpha.histogram()[0] == 0:
            raise ValueError(f'Missing visible or transparent content: {short_id}')
        pixels = target.read_bytes()
        row = {'id':asset_id, 'name':source['name'], 'category':'秋日市集', 'collection':COLLECTION,
               'tags':[source['name'],source['category'],'秋日','市集','水粉','透明','插画',short_id],
               'file':filename, 'module':f'photo-{asset_id}.mjs', 'mediaType':'image/webp',
               'width':decoded.width, 'height':decoded.height, 'byteLength':len(pixels), 'sha256':sha(pixels)}
        rows.append(row)
        provenance.append({'id':asset_id, 'sourceFile':f'design-assets/autumn-market-v1/{source["file"]}',
                           'sourceSha256':source['sha256'], 'sourceWidth':source['width'], 'sourceHeight':source['height'],
                           'sourceByteLength':source['byteLength'], 'generatedAt':source['generatedAt'],
                           'derivativeFile':filename, 'derivativeSha256':row['sha256'], 'derivativeByteLength':len(pixels),
                           'width':decoded.width, 'height':decoded.height, 'maxEdge':MAX_EDGES[short_id],
                           'alphaPreservedAfterResize':True, 'transparentPixels':alpha.histogram()[0]})
    if len(rows) != len(MAX_EDGES) or len({row['id'] for row in rows}) != len(MAX_EDGES):
        raise ValueError('The pack must contain exactly ten unique images')
    others = [row for row in manifest if row.get('collection') != COLLECTION]
    if {row['id'] for row in others} & {row['id'] for row in rows}:
        raise ValueError('Resource identity collides with another collection')
    write_json(manifest_path, others + rows)
    write_json(DESTINATION / 'autumn-market-provenance.json', {
        'collection':COLLECTION, 'date':'2026-11-05', 'requestedModel':'gpt-image-2',
        'generation':'User-authorized local Substrate proxy, one separate request per object; no Canva stock assets copied.',
        'sourceProcessing':'Magenta chroma key removal with soft matte and despill, tight crop, Lanczos resizing, transparent padding. See source-manifest.json.',
        'derivative':{'format':'WebP', 'quality':80, 'method':6, 'exact':True, 'resampling':'Lanczos',
                      'pillowVersion':pillow_version, 'webpVersion':features.version_module('webp'),
                      'rgbLossy':True, 'alphaLosslessAfterResize':True},
        'totalByteLength':sum(row['byteLength'] for row in rows), 'assets':provenance})
    print(f'Prepared {len(rows)} transparent WebP assets, {sum(row["byteLength"] for row in rows)} bytes')


if __name__ == '__main__':
    main()
