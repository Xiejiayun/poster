# Food and dining asset package

This independent package contains 243 accepted assets: 48 photographic-style
images, 100 two-dimensional illustrations, 54 realistic transparent objects, and
41 static clay-style 3D renders. The 3D images are raster artwork, not editable
models. The seven source images requiring revision are excluded.
The original 450-image plan is unfinished; generation stopped at 250 images for
this integration. This package neither changes that plan nor resumes generation.

The original artwork was generated for this project through the user-authorized
local Substrate proxy using `gpt-image-2`. It is AI-generated artwork, not stock
photography or a photograph of an actual restaurant product. The applicable
generation-service terms apply. These records do not assert a separate stock
license or exclusive copyright ownership.

## Source and derivative identity

`provenance.json` retains each generated source identity, accepted PNG identity,
background-processing parameters, visual-review identity, and WebP derivative
identity. The accepted master PNGs remain in the original local generation
archive. They are not required to build this package.

The two accepted local cutout repairs retain their algorithms, parameters, source
and candidate hashes, and repair-script digest. They did not perform new image
generation. Local paths, worker state, credentials, failed attempts, and rejected
images are not distributed.

`prompts.json` retains the exact successful request prompt and generation
parameters for every included image. The prompt-file hash covers the original
UTF-8 text including its single trailing LF; `payloadPromptSha256` covers the
request prompt without that archival LF. Records distinguish 124 snapshots saved
before submission from 119 historical archives reconstructed from verified
original prompts. Historical records are not presented as contemporaneous
request captures.

Full images retain the accepted dimensions and use Sharp 0.35.5 / libwebp 1.6.0,
WebP quality 85, alpha quality 100, effort 4, and smart subsampling. RGB encoding
is lossy; full-size alpha channels are byte-for-byte identical to their accepted
PNG sources. No crop, enlargement, or color overlay is applied. Metadata is
removed. Separate thumbnails fit within 192 by 192 pixels, preserving aspect
ratio and transparency, with WebP quality 80 and alpha quality 100.

## Offline package build

From the repository root, run:

```powershell
node --import ./scripts/source-loader.mjs scripts/build-food-asset-pack.ts
```

The result is `artifacts/food-dining-v1.poster-assets.zip`. The script exports
`buildFoodAssetPack(root, outputFile)` and `validateFoodAssetPack(bytes)`.
It uses committed derivatives and requires neither an image encoder nor network
access. It does not add these image bytes to the View or Operator bundles.

The deterministic ZIP uses STORE entries with a fixed timestamp. It contains
489 files: `manifest.json`, `prompts.json`, `provenance.json`, 243 files under
`images/`, and 243 under `thumbnails/`. The package must be smaller than 64 MiB
and contain fewer than 600 entries. Validation rejects path traversal, duplicate
or unexpected entries, compression, CRC mismatches, and altered identities.

`identity.json` pins the exact manifest bytes and the 243-item count. It is the
small trust record for the editor and is not included in the ZIP. The manifest
in turn pins both source-record files and every image and thumbnail. Catalog
names and styles use the accepted review overrides, including the five-dumpling
screen-print illustration and obliquely viewed strawberry-cake photograph.

The ZIP is an internal Host ingestion artifact, not a file the user should have
to select. The editor integration must make this library available automatically
through Host resource APIs; preparing this directory alone does not complete
that delivery interface. Image bytes become normal local draft assets on
insertion. Only a successful Host commit saves them as SDK SBlob assets.
Reopening a saved document uses the image bytes already saved in that document.
