# Local compatibility inputs

Poster installs published SDK packages at the versions in `package.json` and
`pnpm-lock.yaml`. There are no sibling-checkout links or vendored SDK archives.
The protocol override pins every consumer, including the Agent and Operator
packages, to the same `@unidocs/protocol-platform@0.6.2` contract.

The pnpm patches preserve capabilities used by the migrated Poster editor:

- `@unidocs__view-client@0.4.1.patch`: route optional `prepareForAgent` and
  recovery methods, preserve recovery handoffs and commit receipts across
  MessagePort, and validate their runtime shapes. Legacy Views need not
  implement preparation; legacy Hosts need not implement recovery. JavaScript,
  declarations and maps are patched together.
- `@unidocs__protocol-platform@0.6.2.patch`: add negotiated Agent preparation,
  recovery contracts and runtime validators, including the browser-safe
  `./recovery` export. Recovery receipts extend both logical and wire commit
  requests.

View Client 0.4.1 already encodes every `commitVersion` snapshot as canonical
CBOR and exercises structured-clone boundaries in its local channel. These
upstream behaviors are preserved, along with `listDrafts`, compare render mode
and comment labels; the patches do not reintroduce the old SBlob-only transport
workaround.

The Host baseline is UniDocs commit
`0327f3b31f0e3add72fea5f0ddf1e7b6b44d4629`, observed on upstream main at
2026-10-30T07:09:00.160Z. The ordered Host patches were rebased onto this exact
commit. Service changes and their pure tests follow the portable
`portal-service` boundary; Cloudflare adapter tests retain real D1 coverage.
Mobile navigation uses the upstream account menu and settings routes.
`unidocs-host-agent-preparation.patch` contains the corresponding SDK source,
runtime changes, protocol schemas and regressions. Generated OpenAPI output is
omitted because it is not a local runtime input.

`unidocs-host.json` records the repository, immutable base, observation time,
ordered normalized patch hashes and resulting source-file hashes. It pins the
sampled main commit, rather than following future upstream changes. Source
rebasing and matching compiled SDK files do not establish runtime validation.

Run `pnpm prepare:host` to clone the pinned Host into
`.local/upstream/unidocs`, apply the ordered source patches, install its frozen
lockfile without dependency lifecycle scripts, rebuild only `esbuild` and
`workerd`, and build its local Portal/CAS UI assets with workspace concurrency
one. Other upstream development tools do not need native setup for this path.
`pnpm prepare:host --check`
verifies that baseline, patch contents and required generated assets without
installing or rebuilding. Existing unrelated changes, staged changes and partial
patches are rejected; the script never resets an existing checkout. It does not
copy credentials, launch a service, register a remote type or deploy.

To refresh SDK patches, compile the patched source with Node 24 and the frozen
Host dependencies. The dependency graph selected by
`pnpm --workspace-concurrency=1 --filter @unidocs/protocol-platform... --filter @unidocs/view-client... build`
contains only `protocol`, `protocol-platform`, `svalue-codec` and `view-client`.
Compare the resulting distribution files against the exact published packages:

- Protocol Platform: `dist/index.*`, `dist/view.d.ts*`, `dist/recovery.*`, plus
  the `./recovery` package export.
- View Client: `dist/index.*`.

Use `pnpm patch @unidocs/protocol-platform@0.6.2` and
`pnpm patch @unidocs/view-client@0.4.1`, or equivalent diffs against
integrity-checked published tarballs, then update the workspace patch references
and lockfile. Preserve published manifest fields and dependencies; do not copy
workspace source exports into a published package. Check each patch against a
fresh package and verify every resulting file against the compiled output.

Review SDK patches, the Host manifest and the lockfile together. Run SDK tests
with test-file typechecking, the installed Poster SDK compatibility tests,
affected portable service and Cloudflare adapter regressions, Host UI tests,
and the required Poster typecheck, unit tests, build and real local Host E2E.
Host preparation and recovery require matching SDK and Host implementations.
