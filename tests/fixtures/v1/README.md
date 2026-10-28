# Frozen merged-M1 v1 fixtures

Captured from merged M1 f3b6a0f2ce4b5a8bd7a96bc4b39cd1b954968ec8 using the actual local UniDocs Host and opaque-origin View. Tests must read these fixed bytes, never regenerate them with the current writer.

The historical H0 snapshot is a six-font subset produced under M1's eight-font v1 contract; it is not evidence of an earlier registered contract. Both H0 and A were actual Host commits. Raw .svalue responses preserve SDK SBlob values. contentSha256 hashes photo bytes; blobHash identifies a Host CAS node and is a different value. B/C/D remain local draft assets and have no claimed CAS identity.

The complete ZIP includes every scene/savedScene/undo/redo image. The saved-only-missing ZIP is the unmodified M1 writer output after A left the undo window: savedScene references A, but the ZIP contains only B/C/D. The formal-v1.svalue base and assets/october-still-life.jpg supply the independently captured matching source for migration recovery tests. Do not repair or replace that ZIP.

Native, clipboard and component files were emitted by actual View UI actions. Component UUIDs and ZIP timestamps are intentionally preserved. Canonical scene digests sort object keys recursively while preserving array order and text exactly. The fixture-set digest hashes the canonical sorted file inventory, excluding manifest.json itself.

The capture script is a one-shot tool guarded against changed M1 sources/artifacts. Run it at its recorded producer revision with Node's poster-source condition and source-loader.mjs. A new capture requires a new output directory; existing fixtures are never overwritten.

Photo provenance is retained in assets/README.md, assets/PREMIUM.md and assets/october-provenance.json. Fonts remain in the repository's licensed assets/fonts tree; manifest records all eight distinct identities, including the two Noto Serif weights sharing one file.
