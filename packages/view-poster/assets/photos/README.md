# Bundled photography

`october-still-life.jpg` is a high-quality, screen-oriented derivative of the
original 1088 × 1456 PNG archived in the source project at `C:\workspace\DigitalArtifactMoE\poster\output\october-still-life\assets\october-photograph.png`.
The original remains in that archive; this repository builds from the bundled JPEG. The JPEG retains those dimensions and uses
quality 80, 4:4:4 chroma and mozjpeg in sRGB, with metadata removed and no crop,
recoloring, text or decorative overlay. Its 179,432 bytes free package space for
the Chinese serif family and three independent premium template photographs.

`october-provenance.json` records both hashes and the conversion settings. The
decoded RGB comparison has a mean absolute channel difference of 2.164/255 and
PSNR of 37.43 dB; this is a lossy derivative. It is used only for newly inserted
library assets. Existing saved documents keep their original SDK SBlob bytes.

The photograph was generated with Canva AI for this user's October still-life
poster request. The user explicitly selected photographic rendering instead of
the earlier SVG illustration direction and authorized using the result in the
local Poster templates. Canva media ID: `MAHZExcEyCY`. The original generation
prompt and source record remain in the original project archive at `output/october-still-life/`; their media identity and provenance are recorded here. See [migration scope](../../../../docs/migration.md).

This is AI-generated artwork, not a photograph captured by a photographer or an
asset copied from Canva's stock library. The generation service's applicable
terms still apply; this source record does not assert a separate stock-photo
license or exclusive copyright ownership.

The source SHA-256 is pinned in `manifest.json` and checked both when building
and when loading in the sandbox. The generated module is loaded from the same
local View bundle as the editor; runtime loading does not contact Canva or any
other external service. The bytes are inserted as ordinary local draft assets
and only become saved SDK SBlob assets after the normal Host commit succeeds.

Source record: https://www.canva.com/M/MAHZExcEyCY

The three additional template photographs, prompts and source/license records
are documented in [PREMIUM.md](PREMIUM.md).

The ten transparent autumn illustrations use the same local resource loader; their
PNG sources, generation prompts, alpha checks and WebP derivatives are documented
in [AUTUMN.md](AUTUMN.md). They are exposed separately from photography in the
“秋日市集” material category.
