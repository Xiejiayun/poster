# Fixed text runtime

The v4 text engine uses these six immutable WASM modules in the browser and in
the actual Cloudflare Worker. `manifest.json` binds each file's size and SHA-256;
its `identity` is SHA-256 of `JSON.stringify(modules)` in the recorded order.
`scripts/build-text-runtime.ts` verifies the checked-in bytes before packaging.
Normal builds do not download, compile or regenerate native modules.

## HarfBuzz

- HarfBuzz 15.0.0, commit `35f656a1a2bab548ea7f54a6dd3fba2b09680d14`.
- harfbuzzjs 1.6.4, commit `3f162fa2c6ba68b40839fe2c11502a26632e20df`.
- Emscripten 4.0.13; emsdk commit `404dc1ec13f64fce1af1eaf5c007e18212f63527`.
- Source repositories: <https://github.com/harfbuzz/harfbuzz>,
  <https://github.com/harfbuzz/harfbuzzjs>,
  <https://github.com/emscripten-core/emsdk>.

`scripts/rebuild-harfbuzz.mjs` verifies all three checkout commits, adds the
status/script C API exports, and marks a buffer unsuccessful on exhausted
`max_ops` before `buffer->leave()` resets that counter. It builds with a 32 MiB
maximum linear memory and no dynamic execution or filesystem support. The
complete flags and source patch digests are in `harfbuzz-build.json`. No shaping
algorithm is replaced. Poster calls the C API through its own typed adapter;
the generated JavaScript glue is not shipped.

For reproducibility, prepare those pinned checkouts under
`.local/m4-hb-build/{harfbuzzjs,emsdk}`, with the pinned HarfBuzz checkout at
`harfbuzzjs/harfbuzz`, and install Emscripten 4.0.13 there. Run
`node scripts/rebuild-harfbuzz.mjs` on Windows. `POSTER_TEXT_BUILD_ROOT` can select
another explicitly prepared build directory. The script writes only its build
checkout/output and checks the resulting WASM against the reviewed manifest;
it does not replace the checked-in artifact. The recorded reproduction used
the SDK's Python 3.13.3 and Node 22.16.0.

## WOFF2 codec and callback bridges

`codec.wasm` derives from the exact published `woff2-codec@0.3.2` module, source
SHA-256 `722e8daff7f11f907f3e89bc656c17e7e56cbf1ecf75ea090d2a5b3ae13e63b9`.
Only its existing memory maximum descriptor is reduced from 2 GiB to 64 MiB.
The four tiny callback modules import a typed function `e.f` and export it as
`f`. Their signatures are fixed to the outline callbacks used by Poster.

After `pnpm install`, run `node scripts/reproduce-text-sidecars.mjs`. It verifies
the published codec digest, reproduces these five modules in ignored
`.local/text-runtime-rebuild`, and checks all resulting sizes/digests against
the manifest. The versioned `woff2-codec` JavaScript patch only makes the unused
URL initializer removable when bundling an injected-module Worker. It does not
change the codec algorithm or native module.

Browser delivery uses a same-origin ESM byte module; each native module's digest
is checked before browser compilation. The Worker imports static `CompiledWasm`
modules. Its artifact digest includes `worker.js` and all six sidecars. Worker
code instantiates those modules without runtime compilation. Local Host CSP
permits `wasm-unsafe-eval` only in the View script policy; the opaque origin,
`connect-src 'none'` and `worker-src 'none'` remain enforced.

The source and decoded-font LRUs are cache limits, not a bound on total heap:
an active resolved-font capability retains its private bytes until released.
The two native linear-memory maxima apply independently.

## Licenses

HarfBuzz and wrapper notices are retained as `HarfBuzz-COPYING.txt` and
`harfbuzzjs-LICENSE.txt`. Codec, Google WOFF2/Brotli and toolchain notices are
retained in `woff2-codec-LICENSE.txt`, `woff2-codec-NOTICES.md`, `codec-licenses/`
and `toolchain-licenses/`. The licensed original builtin fonts are unchanged in
`packages/view-poster/assets/fonts`; their transport compression is separate
from this runtime. Builtin OTF/TTF transport uses Brotli quality 11/font mode with
fixed compressed identities in `builtin-font-transport.json`. Builds verify
those identities; the browser verifies compressed bytes before decoding and
original font bytes afterward. Uploaded fonts never use that transport decoder.

`notices.json` records the origin, exact byte length and SHA-256 of every
distributed runtime notice. Builds reject missing or changed notice bytes. The
registered View ZIP includes their full text in `licenses.html`, together with
the existing font OFLs. The executable `worker.js` contains the same complete
notices in an esbuild line-comment banner, which safely preserves upstream
`*/` text and keeps source-map offsets correct. A separate local text file is
not used as a substitute for notices in the shipped Worker.

`js-licenses/` retains the exact published licenses of the M4 text engine's
JavaScript dependencies and the transitive modules it bundles. The Brotli 1.3.3
package declares MIT in its original `package.json`, but publishes no standalone
MIT license file; its decoder sources retain Google Apache-2.0 headers. We keep
that package metadata, the unmodified `dec/decode.js` copyright/license header,
and the complete Apache-2.0 license from apache.org. The pinned upstream tag
resolves to `e36051345f6d27a56e5f39ea70d2f789b8574046`; this is distinct from the
Google Brotli MIT code in the WOFF2 native codec. No replacement copyright or
license text is invented for the package. `toolchain-licenses/harfbuzz-musl.txt`
additionally preserves the exact musl notice from the Emscripten 4.0.13 build;
the codec's Emscripten 6.0.9 musl notice remains unchanged alongside it.

Unicode data has its own notices in addition to the JavaScript package licenses.
We retain the official Unicode License v3 and a fixed official historical
Unicode-DFS-2016 notice, plus the original UCD ReadMe notices for the versions
used: Unicode 13.0.0 by `bidi-js@1.0.3`, 14.0.0 by `linebreak@1.1.0`, and 17.0.0
by `unicode-segmenter@0.17.3`. The linebreak README still says 13; its published
trie is byte-identical to `src/classes.trie` at source commit
`71bb535aa97229a7602752f74563f8c2d24e71de`, whose generator reads Unicode 14,
and matches all explicit entries of the official 14.0.0 `LineBreak.txt`.
The upstream unicode-segmenter repository additionally retains the original
Rust unicode-segmentation MIT notice for its ported implementation; we include
that exact notice from commit `d9d3c4ea8a95c70b0a124b71e45e4eb93228808f`.
These versions describe the pinned dependencies; they do not imply uniform
Unicode-version support across all shaping, segmentation and breaking stages.
