# M4 font admission fixtures

`PosterCFF2Fixture-Regular.otf` is a small **static CFF2** font derived from the
unchanged bundled `NotoSansSC-Regular.subset.otf`. It retains space, `ABg`, and
`海报`, plus their necessary glyph/layout dependencies. The derived font has a
distinct family/PostScript name and is licensed under SIL OFL 1.1; the full
upstream copyright and license are in `OFL.txt`.

Run `python tests/fixtures/m4-fonts/generate-cff2.py` from a Python environment
with `fontTools==4.60.1`. The generator checks the original font SHA-256, preserves
timestamps, subsets before converting CFF1 to CFF2, and never writes to the
bundled-font or frozen v1/v2/v3 fixture directories. `cff2-manifest.json` records
the input/output digests and independent FontTools advance/bounds expectations.
The generator verifies these expectations remain identical after conversion.

The regression exercises admission, shaping, used CFF2 charstring drawing, and
complete text layout. This static fixture does **not** cover CFF2 variation
stores or claim exhaustive CFF2 compatibility.
