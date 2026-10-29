"""Derive a tiny, static CFF2 regression font without altering bundled fonts.

Run with fontTools==4.60.1 installed. Only files in this fixture directory
are written. The original source SHA and deterministic timestamps are pinned.
"""
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile

import fontTools
from fontTools import subset
from fontTools.cffLib.CFFToCFF2 import convertCFFToCFF2
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SOURCE = ROOT / "packages/view-poster/assets/fonts/NotoSansSC-Regular.subset.otf"
SOURCE_DIGEST = "bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8"
SAMPLE = " ABg海报"
assert fontTools.__version__ == "4.60.1", "Use the documented FontTools version"
assert sha256(SOURCE.read_bytes()).hexdigest() == SOURCE_DIGEST, "Bundled source changed"

font = TTFont(SOURCE, recalcTimestamp=False)
options = subset.Options()
options.name_IDs = ["*"]
options.name_legacy = True
options.name_languages = ["*"]
options.notdef_outline = True
options.recalc_timestamp = False
subsetter = subset.Subsetter(options=options)
subsetter.populate(text=SAMPLE)
subsetter.subset(font)

# Give the derived test font its own identity, preserving copyright/license names.
names = {1: "Poster CFF2 Fixture", 2: "Regular", 3: "PosterCFF2Fixture-Regular-1",
         4: "Poster CFF2 Fixture Regular", 6: "PosterCFF2Fixture-Regular",
         16: "Poster CFF2 Fixture", 17: "Regular"}
for record in list(font["name"].names):
    if record.nameID in names:
        font["name"].setName(names[record.nameID], record.nameID,
                            record.platformID, record.platEncID, record.langID)
for name_id, value in names.items():
    font["name"].setName(value, name_id, 3, 1, 0x409)


def metrics(value):
    glyph_set, cmap = value.getGlyphSet(), value.getBestCmap()
    records = []
    for character in SAMPLE:
        name = cmap[ord(character)]
        pen = BoundsPen(glyph_set)
        glyph_set[name].draw(pen)
        records.append({"text": character, "gid": value.getGlyphID(name),
                        "advance": value["hmtx"][name][0], "bounds": pen.bounds})
    return records


before = metrics(font)
convertCFFToCFF2(font)
assert "CFF2" in font and "CFF " not in font and "fvar" not in font
target = HERE / "PosterCFF2Fixture-Regular.otf"
font.save(target)
font.close()
reopened = TTFont(target, recalcTimestamp=False)
after = metrics(reopened)
assert before == after, "Conversion changed the sampled glyphs"
manifest = {
    "generator": "fontTools 4.60.1; subset then CFFToCFF2; static CFF2",
    "source": str(SOURCE.relative_to(ROOT)).replace("\\", "/"),
    "sourceSha256": SOURCE_DIGEST,
    "file": target.name,
    "sha256": sha256(target.read_bytes()).hexdigest(),
    "byteLength": target.stat().st_size,
    "upem": reopened["head"].unitsPerEm,
    "sample": SAMPLE,
    "glyphs": after,
}
reopened.close()
copyfile(ROOT / "packages/view-poster/assets/fonts/NotoSansSC-OFL.txt", HERE / "OFL.txt")
(HERE / "cff2-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps({key: manifest[key] for key in ["file", "byteLength", "sha256"]}))
