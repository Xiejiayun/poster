# Bundled fonts

The editor loads these font bytes from local JavaScript modules, verifies their SHA-256 digests, and uses the same fonts for Canvas, thumbnails, PNG/JPEG/PDF and self-contained SVG export. No remote font request is made.

| IDs | Family | Weights | Source / optical size |
| --- | --- | --- | --- |
| `noto-regular`, `noto-bold` | Noto Sans SC | 400 / 700 | Existing version 1 subset OTF, unchanged |
| `bodoni-regular`, `bodoni-bold` | Bodoni Moda | 400 / 700 | Static TTF instances, `opsz=18` |
| `dm-regular`, `dm-bold` | DM Sans | 400 / 700 | Static TTF instances, `opsz=14` |
| `noto-serif-regular`, `noto-serif-bold` | Noto Serif SC | 400 / 700 | One shared subset WOFF2, variable axis restricted to 400–700 |

All four families are licensed under SIL OFL 1.1; their complete licenses are in this directory and are included in the View's `licenses.html`. The Latin families explicitly fall back to the bundled Noto font of the same weight for Chinese and other missing primary glyphs. Characters absent from both families are reported and prevent export. SVG embeds the selected font and the Noto fallback only when a used character requires it.

The variable source fonts and their OFL licenses are retained in the checked-in `sources/` directory. They have these SHA-256 digests:

- `BodoniModa.ttf`: `550f5e34ee0a828d7941b1fe9bc58b34e5260d3f33a61532e6d0a0114e79a5cf`
- `DMSans.ttf`: `8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d`

To regenerate the four static files, run `python scripts/instantiate-fonts.py` from the project root with fontTools 4.60.1 installed. The script pins both axes, preserves the original font timestamp, assigns explicit static family/weight names, and copies the OFL files. Font digests and versions are recorded in `packages/doctype-poster/src/model.ts`; the build refuses mismatched bytes. Regular builds use the checked-in static files and do not require Python.

The new Chinese serif fonts retain the entire existing Noto Sans SC character set (8,618 Unicode code points, including 7,832 unified ideographs), rather than only the words in the bundled templates. The source's default simplified-Chinese glyphs are preserved. The subset retains horizontal kerning, ligatures and character composition; unrelated regional alternates and vertical-layout features are omitted because Poster currently edits horizontal text. Hint programs are removed for compact browser delivery; the glyph outlines remain vector curves.

Both document font IDs share one WOFF2 file, approximately 2.98 MB, to keep the View archive within its existing 8 MiB limit. The variable weight range is narrowed to 400–700; the editor exposes only the two existing weight choices, 400 and 700. `FontFace` and SVG select the explicit document weight. Existing regular/bold UI semantics are preserved. The source's original ExtraLight default name is corrected to a Regular default after changing the axis default to 400. Font modules remain below the existing 4 MiB per-file limit.

Run `python scripts/subset-serif-fonts.py` with `fonttools[woff]==4.60.1` and `brotli==1.2.1` to reproduce the WOFF2 file. The script downloads source files only when absent, caches them under ignored `.local/font-sources/`, and verifies every source and output digest. The source is the official [Google Fonts Noto Serif SC directory](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/notoserifsc), pinned to commit `e7db6ca603fd4862010383ff17ffd6cc4ffac1c0`:

| Source file | SHA-256 |
| --- | --- |
| `ofl/notoserifsc/NotoSerifSC[wght].ttf` | `050080d9255a86808f2945bffac582b31ef32bc36411ce29563b4961670c66f9` |
| `ofl/notoserifsc/OFL.txt` | `5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6` |

The six existing font IDs, metadata and bytes stay unchanged. New serif IDs extend the snapshot schema's font catalog, so local registration selects a new document type by schema fingerprint. Old `.poster` files remain importable into the new type; installing the extended catalog into an old immutable contract is unsupported.