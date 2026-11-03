# PDF structural inspection

Use a real Python executable configured by the caller (for example `POSTER_PYTHON`), with the exact dependencies in `requirements.txt`:

```powershell
& $env:POSTER_PYTHON -B tests/pdf/inspect_pdf.py input.pdf report.json
& $env:POSTER_PYTHON -B -m unittest discover -s tests/pdf -p 'test_*.py'
```

The inspector only reads the PDF and writes JSON. It never writes, repairs, generates, or reserializes a PDF. Success exits `0`; an invalid input or unsupported feature writes a `failed` report and exits `1`. A separate `.json` report path is required. Reports include input basename/size/SHA-256 and Python/pypdf/Pillow versions, with no machine-specific path. Input and output directories are selected by the caller.

The supported profile is the current Poster PDF 1.4 writer: one traditional xref table, at most 20 pages and 65,535 objects, explicit Media/Crop/Trim/Bleed boxes, ordinary paths/clips, ExtGState alpha/blend, Forms, axial/radial RGB/Gray/CMYK shadings with type 2/3 functions, and 8-bit RGB/Gray/CMYK image samples in unfiltered, Flate, or JPEG streams. Named color spaces, patterns, inline images, image stencils, explicit `/Mask`/`Matte`, ExtGState soft masks, Type3 fonts, and other filters/functions/operators are rejected explicitly. RGB output is a product requirement that callers can assert from the recorded color spaces; the inspector also identifies a mismatched declared/JPEG color mode.

Inspection independently verifies each xref offset/object identity, all nested object references, the page tree's counts/parents/unique leaves, and recursive resources and Form content. It rejects pypdf recovery warnings. Flate decoding must end at a complete checksum with no trailing data; every image and grayscale `/SMask` is fully decoded and its dimensions, components, sample count, and pixel hash are recorded. Cycles, nesting, file bytes, stream expansion, pixel count, and total operator work have explicit guards. Inspection limits are not claims about the editor's browser memory budget.

Each image also records its encoded stream SHA-256. M7's actual mobile photo document binds that JPEG to an independent normalization of the original downloaded native asset in the same engine (`HTMLImageElement`, sRGB Canvas, JPEG quality 0.9), and checks PDF placement/DPI against the native crop and transform. The original native/SBlob image bytes remain unchanged; PDF JPEG normalization does not preserve the original JPEG encoding. The entire exported PNG and 96 DPI Poppler rendering remain available, with full-page mean, channel-difference quantiles and vertical-third means explicitly diagnostic for the natural photograph. Each mobile slot additionally creates a separate real Host document using the unchanged M5 `vectorFixture`, saves and reopens it, and requires the original whole-page mean < 1 and exact background/red/blue samples. That strict fixture does not replace the real photo export or relax any existing M5 oracle.

`counts` separates unique resources from actual drawing operations. Page `operatorCounts`, path/paint/clip counts and Form/shading/image placements include every Form invocation. Image `ctm` maps its unit square to unrotated page points, including `UserUnit`; `pixelToPdfPt` maps top-left source pixel coordinates to those points. `minimumDpi` is `72 / sigmaMax` of that matrix's linear part, accounting for scale, shear and reflection. Page viewer rotation is recorded and does not change DPI. Soft-mask usage is attached to each image placement through its resource identity.

Zero font resources is expected when text is converted to paths. It is not evidence that the correct glyphs, layout, or text were exported. Structural parsing and full image decoding also do not replace Poppler/Canvas visual comparison, color-management validation, or checks against the source scene.

Unit tests construct dictionaries and streams in memory for failure and matrix oracles; they do not author PDF files. Run the CLI separately on PDFs produced by the actual writer or Host export flow, and retain its JSON alongside those artifacts.

`runtime.ts` exposes the same checks to Node tests and Host E2E code:

```ts
const inspection = await inspectPdf(pdfPath);
const pages = await renderPdf(pdfPath, { dpi: 96 });
// Optional: page is one-based; outputDirectory contains a fresh render subdirectory.
const [page] = await renderPdf(pdfPath, { dpi: 300, page: 2, outputDirectory });
```

`inspectPdf` writes `<basename>.inspection.json` beside the actual export, verifies its SHA-256 and exact pinned pypdf/Pillow versions, and returns the strict inspection report. `renderPdf` invokes Poppler on complete pages and returns ordered `{ page, path, bytes }` PNG records. It uses a fresh directory on every call so previous renders cannot satisfy the current test. The tests decode those PNGs and compare page dimensions, colors and image/shadow placement with source Canvas PNGs; embedded-image counts or operator searches are not visual proof.

Set `POSTER_PYTHON` and `POSTER_PDFTOPPM` to real executables, or provide `python` and `pdftoppm` on `PATH`. Install Python dependencies from `tests/pdf/requirements.txt` and install Poppler separately. Missing dependencies, nonzero exits, parser recovery and renderer diagnostics fail the test; they are never skipped or replaced by mock success. `tests/view/export.test.ts` retains its PDFs, reports and rendered pages under ignored `.local/test-artifacts/pdf-export/`.

For its legacy-text and image-mask fixtures, `compare_export_rasters.py` first verifies every lossless RGB/SMask replacement against the corresponding original Canvas crop and reconstructs the complete source page exactly. It then independently writes an opaque background and those verified images using pypdf, without copying production paths or hole clips, and requires exact whole-page Poppler equality. This oracle accepts only the declared opaque, axis-aligned 96 DPI fixtures; unsupported transforms, blends, sampling or overlapping replacements fail. Direct Canvas/Poppler samples and full-page differences remain diagnostic because the PDF renderer resamples natural image edges. Original solid-color assertions remain in the browser tests. No tolerance is widened and no edge pixels are excluded.

`m5-pdf-raster-stream.test.ts` observes the actual streaming renderer's row buffers without replacing their ownership, then verifies that strict-decoded PDF RGB and SMask hashes match those rows exactly. Origin-zero cases run real input capture, `preparePdfPage` and `appendTo` with unchanged production geometry and admission. Direct helper cases additionally cover internal row bands, far coordinates, shifted tile grids and cancellation after a real cross-band read. Both paths cover transparent and opaque page backdrops, a semiopaque overlapping shape, and 96/300 DPI. Explicit allocation and page-resource counters must return to zero.

`compare_raster_stream.py` independently constructs PDF 1.4 pypdf images plus SMask from captured pixels and physical placement; Poppler output must match every baseline pixel exactly. Mixed vector/raster cases add only the declared opaque background and separate vector marker, without reproducing the production hole clip. Poppler's sampling can differ from unresampled Canvas pixels even at nominal 1:1, so full-page and perimeter raw differences remain diagnostic. The original gradient-only boundary is also checked against a fixed backing color, so moving a replacement cannot hide the earlier double-alpha seam, and the entire raw outer guard must be transparent or exactly the opaque page color. Every edge-case native pixel is checked with the frozen independent gradient model: exact rational hard-stop ties allow the two correctly composited endpoints; only the declared gradient footprint permits alpha residual ≤1 and premultiplied channel residual ≤2; other pixels must match exactly. Full-scene native sampling retains its separate independent model tests. The inspector remains read-only; only the comparison script authors clearly named independent baseline PDFs.
