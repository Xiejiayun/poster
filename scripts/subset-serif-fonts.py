"""Reproduce the bundled Chinese serif WOFF2 from a pinned OFL source.

Requires fonttools[woff]==4.60.1 and brotli==1.2.1. Source downloads are cached
under ignored .local/font-sources; ordinary Poster builds use checked-in WOFF2.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

import brotli
import fontTools
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".local" / "font-sources"
FONT_DIRECTORY = ROOT / "packages" / "view-poster" / "assets" / "fonts"
COMMIT = "e7db6ca603fd4862010383ff17ffd6cc4ffac1c0"
BASE_URL = f"https://raw.githubusercontent.com/google/fonts/{COMMIT}/ofl/notoserifsc"
SOURCE_SHA256 = "050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9"
LICENSE_SHA256 = "5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6"
LEGACY_SHA256 = "bf470d7c4e60bfa7a68116576d0800261a58a4593e7f2dee7160cf7d85f7fca8"
OUTPUT_SHA256 = "4643f52fbfc9957298cd0f8622a4b2af4d59584883c2f5a465559adec2e4fdae"
EXTRA_CHARACTERS = "慢一点，才看得见把日常磨成风味万物有形蓝晒植物影像展。；：！？（）《》「」—·"


def pinned_file(name: str, remote_name: str, digest: str) -> Path:
    target = CACHE / name
    if not target.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with urlopen(f"{BASE_URL}/{remote_name}", timeout=120) as response:
            content = response.read()
        if sha256(content).hexdigest() != digest:
            raise ValueError(f"Downloaded source digest changed: {name}")
        target.write_bytes(content)
    if sha256(target.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Cached source digest changed: {name}")
    return target


if fontTools.__version__ != "4.60.1" or brotli.__version__ != "1.2.1":
    raise RuntimeError("Reproducible output requires fonttools[woff]==4.60.1 and brotli==1.2.1")
parser = ArgumentParser(description=__doc__)
parser.add_argument("--output-dir", type=Path, default=FONT_DIRECTORY, help="Optional isolated output directory for reproducibility checks")
destination = parser.parse_args().output_dir
destination.mkdir(parents=True, exist_ok=True)

source = pinned_file("NotoSerifSC-Variable.ttf", "NotoSerifSC%5Bwght%5D.ttf", SOURCE_SHA256)
license_path = pinned_file("NotoSerifSC-OFL.txt", "OFL.txt", LICENSE_SHA256)
legacy_path = FONT_DIRECTORY / "NotoSansSC-Regular.subset.otf"
if sha256(legacy_path.read_bytes()).hexdigest() != LEGACY_SHA256:
    raise ValueError("Legacy character-set reference changed")
with TTFont(legacy_path) as legacy:
    characters = set(legacy.getBestCmap()) | set(map(ord, EXTRA_CHARACTERS))

font = TTFont(source, recalcTimestamp=False)
unavailable = characters - set(font.getBestCmap())
if unavailable:
    raise ValueError(f"Source lacks requested characters: {sorted(unavailable)}")
# Preserve the existing editor's complete character set and horizontal shaping.
# Both exposed weights share one file so the opaque View stays in its 8 MiB ZIP
# budget; FontFace and SVG still select the document's explicit 400/700 weight.
options = subset.Options()
options.hinting = False
options.layout_features = ["kern", "liga", "clig", "ccmp"]
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17]
subsetter = subset.Subsetter(options=options)
subsetter.populate(unicodes=characters)
subsetter.subset(font)
instantiateVariableFont(font, {"wght": (400, 400, 700)}, inplace=True, optimize=True)
# The upstream variable font names its 200 default "ExtraLight". Our narrowed
# font defaults to 400, so use the actual family with a Regular default face.
names = {1: "Noto Serif SC", 2: "Regular", 3: "NotoSerifSC-wght400-700-poster-v1",
         4: "Noto Serif SC", 6: "NotoSerifSC-Poster-v1", 16: "Noto Serif SC", 17: "Regular"}
for record in list(font["name"].names):
    if record.nameID in names:
        font["name"].setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)
for name_id, value in names.items():
    font["name"].setName(value, name_id, 3, 1, 0x409)
font.flavor = "woff2"
target = destination / "NotoSerifSC-Variable.subset.woff2"
font.save(target)
font.close()
content = target.read_bytes()
if sha256(content).hexdigest() != OUTPUT_SHA256:
    raise ValueError("Generated font differs from the pinned output; inspect tool versions before updating metadata")
(destination / "NotoSerifSC-OFL.txt").write_bytes(license_path.read_bytes())
print(f"{target.name}: {len(content)} bytes, sha256={sha256(content).hexdigest()}", flush=True)
