"""Reproduce the checked-in static OFL fonts from the retained variable sources."""
from hashlib import sha256
from pathlib import Path
from shutil import copyfile

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


root = Path(__file__).resolve().parent.parent
source = root / "packages" / "view-poster" / "assets" / "fonts" / "sources"
destination = root / "packages" / "view-poster" / "assets" / "fonts"
for family, display_name, optical_size, digest in [
    ("BodoniModa", "Bodoni Moda", 18, "550f5e34ee0a828d7941b1fe9bc58b34e5260d3f33a61532e6d0a0114e79a5cf"),
    ("DMSans", "DM Sans", 14, "8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d"),
]:
    if sha256((source / f"{family}.ttf").read_bytes()).hexdigest() != digest:
        raise ValueError(f"Variable source font changed: {family}")
    for style, weight in [("Regular", 400), ("Bold", 700)]:
        font = TTFont(source / f"{family}.ttf", recalcTimestamp=False)
        # These optical sizes are not named STAT instances, so assign static names
        # explicitly instead of asking the instancer to pick a named instance.
        instantiateVariableFont(font, {"wght": weight, "opsz": optical_size}, inplace=True, optimize=True)
        assert "fvar" not in font, "All variation axes must be pinned"
        names = {1: display_name, 2: style, 3: f"{family}-{style}-opsz{optical_size}",
                 4: f"{display_name} {style}", 6: f"{family}-{style}-opsz{optical_size}", 16: display_name, 17: style}
        for record in list(font["name"].names):
            if record.nameID in names:
                font["name"].setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)
        for name_id, value in names.items():
            font["name"].setName(value, name_id, 3, 1, 0x409)
        font["OS/2"].usWeightClass = weight
        font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~(1 << 5 | 1 << 6)) | (1 << (5 if weight == 700 else 6))
        font["head"].macStyle = (font["head"].macStyle & ~1) | (1 if weight == 700 else 0)
        target = destination / f"{family}-{style}.ttf"
        font.save(target)
        font.close()
        print(f"{target.name}: {sha256(target.read_bytes()).hexdigest()}")
    copyfile(source / f"{family}-OFL.txt", destination / f"{family}-OFL.txt")
