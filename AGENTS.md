# Poster

Independent UniDocs document type. Keep the `doctype-poster`, `view-poster`, and `poster-operator` package boundaries aligned with Diagram. The original MVP was one editable autumn-market template. The current user-authorized scope expands the local editor toward Canva-style design workflows; track implemented features and remaining product scope in `docs/canva-feature-matrix.md`. Never describe the local editor as full Canva parity or simulate unavailable cloud services with success messages.

Current acceptance targets desktop Web in Chromium, Firefox, and WebKit. Mobile and tablet adaptation is deferred; do not make phone layouts, touch emulation, or physical mobile-device checks delivery requirements. Preserve desktop keyboard accessibility and real Host integration checks.

Run `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm test:e2e`. Typecheck includes tests and scripts. Builds and unit tests use pinned published SDK packages with versioned patches; do not add links to another working tree. Run `pnpm prepare:host` before local integration to prepare the pinned UniDocs Host in ignored `.local/upstream/unidocs`. `UNIDOCS_ROOT` can select an explicitly prepared compatible Host checkout; do not modify that checkout or use production endpoints. See `docs/local-trial.md` for setup and `docs/migration.md` for migration scope.

Snapshot assets contain real SDK SBlob values. Drafts keep image bytes locally; only a successful Host commit marks a version saved. Preserve drafts on failed storage, concurrent saves, and conflicts. Use Host download and blob APIs inside the opaque-origin View sandbox.

Local services and generated credentials belong in ignored `.local/`. Do not include credentials in reports or screenshots. Historical reports and user data remain in the original source directory and are not validation evidence for this checkout. Keep bundled font/photo licenses and provenance; variable Latin font sources live in `packages/view-poster/assets/fonts/sources`. Production deployment is outside this migration.
