# Native pixel acceptance for tiled PDF replacement regions

`tests/view/m5-pdf-pixels.test.ts` runs in the ordinary Vitest suite and therefore
in `pnpm verify`. It uses the actual production tile planner and renderer.
It stores complete RGBA, PNG and changed-pixel records in a fresh ignored test
artifact directory. Its evidence binds each artifact and browser bundle by SHA,
records the browser version, and identifies the actual font bytes and module.

The fixed fixture includes a transparent backdrop, a duplicate gradient stop at
0.5, multiply compositing, positive and negative off-trim shadow casters, a
flipped/skewed parent, blur, actual PNG pixels with a transparent hole, contain
and cover mapping, and a diamond mask. The 36-case matrix is gradient alone,
rectangular cover photo alone, and the complete fixture, each at 96/150/300 DPI,
global translation 0/10000, and output tile origins 0/17.

## Independent candidates and fixed residuals

RGBA readbacks are compared in premultiplied channel units. The fixed residual
allowance is alpha at most 1 and premultiplied RGB at most 2. These bounds are not
increased when the canonical result or actual renderer fails the model.

For the gradient, scale is n/32 where n is 32, 50 or 100. At destination pixel
center `(px + 0.5, py + 0.5)`, the local coordinate numerators are
`x = (2*px + 1)*16 - n*(75 + shift)` and
`y = (2*py + 1)*16 - n*(35 + shift)`. Its projection is
`N = 100*x + 105*y`, `D = 21025*n`.
Only the exact equality `2*N === D` admits either declared adjacent stop:
`[51,204,255,170]` or `[255,255,0,102]`. Known backdrop and multiply layers are
independently composed into those candidates. Non-tie pixels cannot choose the
other endpoint. Small smooth-gradient differences retain the fixed residual
bounds; the pixel footprint must intersect the predefined gradient frame.

For the cover photo, transformed destination centers are
`localX = (px + 0.5)/scale - shift - 120` and
`localY = (py + 0.5)/scale - shift - 155`.
Source coordinates are `sx = 32 + 0.8*localX`, `sy = 10 + 0.8*localY`, with source
pixel centers at `i + 0.5`. The analytic mask is the union of bilinear footprints
that cross source color/alpha edges x=62/80/98 or y=35/50/65. Element clip edges
are checked separately and require exact equality to the canonical result.

For each coordinate u=sx-0.5 (and v=sy-0.5), native sampler candidates use
floor(16*u)/16 or ceil(16*u)/16. An exactly integral 16*u admits the preceding
step or the exact step; a 1e-8 epsilon addresses only double arithmetic in this
coordinate calculation. Each common x/y pair produces one complete RGBA
candidate through independent bilinear filtering. It then applies
`floor(floor(filteredPremultipliedChannel) * opacity)` to all four channels.

Before testing the product, a separate native Canvas calibration renders a
fixed two-pixel source at five known fractions and four opacities. All 20 cases
must fit that staged model within the same fixed residuals. For example, filtered
alpha 191.5 becomes 191 and opacity 0.8 becomes 152. This is a finite model of the
recorded browser version, not a normative guarantee of the Canvas API.

Both canonical and actual pixels must match the model, even when their bytes
are identical. Both tile grids are checked against the same model and each
other. Outside the predefined sets, canonical equality is exact. The complete
changed-pixel records distinguish exact ties, source-filter footprints and
small smooth-gradient quantization; they never define the mask after rendering.

## Capacity and failure paths

A separate fresh page uses actual bundled Noto Sans SC text with a shadow at all
three DPIs and both tile grids. Working canvases must exceed 512 pixels and the
entire result must equal its full reference exactly. Each returned tile is
released twice to check ownership idempotence. The recorded font byte digest
must equal its checked-in identity.

Before any reference Stage exists, a cold automatic-ratio path checks the four
backing canvases plus Konva's temporary ratio/farbling probes. Real failures are
injected during Stage context construction, Layer context construction, native
resize, drawing, and readback. Post-draw cancellation and budget rejection are
also exercised. Native canvas dimensions, scratch pixels and budget usage must
all return to zero; failed constructors must not leave the temporary factory
hook installed, automatic drawing disabled, or a Stage registered. Each failure
waits for a real animation frame and still requires no uncaught browser errors.
The two farbling context/readback failures run on separate fresh pages before
the four backing canvases grow. Budget rejection must create no DOM node and
retain the typed `PdfCapacityError` with `batch-working-bytes` capacity kind.

These native tests establish tile source coverage, sampling and ownership.
Final PDF acceptance additionally requires actual writer rows, independent
strict parsing, and Poppler comparison of internal seams and mixed vector/raster
replacement boundaries. Native comparisons alone do not accept that boundary.
