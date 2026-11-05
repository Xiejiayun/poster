# Autumn market transparent illustration pack

Ten original gouache-style objects were generated separately on 2026-11-05 with
the user-authorized local Substrate proxy and requested model `gpt-image-2`.
Canva was referenced only for modular illustration categories and composition;
these images were not downloaded from Canva's stock library. The generation
service's applicable terms still apply. This record does not assert an independent
stock license or exclusive copyright ownership.

`autumn-market-prompts.json` contains the exact prompts and request settings.
The transparent PNG sources and their hashes are retained in
`design-assets/autumn-market-v1/`. They were produced by magenta chroma-key
extraction, soft matte/despill, cropping and transparent padding. Paper and tape
keep their own opaque paper color; the space outside each object is transparent.

The checked-in WebP derivatives are used by both the View and Operator. They use
Pillow 12.3.0, Lanczos resizing, WebP quality 80/method 6, and preserve the resized
source's alpha bytes exactly. RGB is lossy. Their smaller dimensions are intended
for the supplied screen poster; original transparent PNGs remain available for
larger compositions. `autumn-market-provenance.json` records every source and
derivative identity, dimensions, encoding parameters and alpha check.

Run `python scripts/prepare-autumn-assets.py` with Pillow 12.3.0 / libwebp 1.6.0 to rebuild these
derivatives. Normal `pnpm build` reads pinned bytes and does not run Python or call
an image service. Build and runtime verify size, header and SHA-256. Images use
the existing local module and draft/Host SBlob paths; no external image request
or credentials are included in the editor.
