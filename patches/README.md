# Local compatibility inputs

Poster installs published SDK packages at the versions in `package.json` and
`pnpm-lock.yaml`. There are no sibling-checkout links or vendored SDK archives.
The protocol override pins every consumer, including View Client's older
transitive dependency, to the same `@unidocs/protocol-platform@0.6.0` contract.

The pnpm patches preserve capabilities used by the migrated Poster editor:

- `@unidocs__view-client@0.4.0.patch`: encode SBlob-bearing `commitVersion`
  snapshots as canonical CBOR across MessagePort, exercise that boundary in the
  local channel, and route the optional `prepareForAgent` method. Legacy Views
  need not implement the optional method. JavaScript, declarations and maps are
  patched together.
- `@unidocs__protocol-platform@0.6.0.patch`: add the negotiated
  `prepareForAgent` capability and its request/response declaration.

Both patches come from the previously validated Poster integration based on
UniDocs commit `ee68a34f8f77c9d118cbf773a4934aa80a934ec5`. The corresponding
source changes are retained in `unidocs-host-agent-preparation.patch`; its
runtime changes, protocol schemas, SDK source and regression tests are included.
Generated OpenAPI output is omitted because it is not a local runtime input.
`unidocs-host.json` records the repository, immutable base, normalized patch hash
and hashes of every patched source file. On 2026-10-27, upstream main
`92b651f457be26a5083ace06edfbfbe1d2137b1d` still lacked the View Client SBlob
commit conversion and `prepareForAgent` protocol, so preparation uses the pinned
baseline and does not apply the patch to an arbitrary latest checkout.

Run `pnpm prepare:host` to clone the pinned Host into
`.local/upstream/unidocs`, apply the checked-in source patch, install its frozen
lockfile and build its local Portal/CAS UI assets. `pnpm prepare:host --check`
verifies that baseline, patch contents and required generated assets without
installing or rebuilding. Existing unrelated changes, staged changes and partial
patches are rejected; the script never resets an existing checkout. It does not
copy credentials, launch a service, register a remote type or deploy.

The source build also emits `packages/view-client/dist/index.*` and
`packages/protocol-platform/dist/view.d.ts*`. To refresh these patches, compare
only those files against `pnpm patch @unidocs/view-client@0.4.0` and
`pnpm patch @unidocs/protocol-platform@0.6.0`, then run `pnpm patch-commit`.
Review the patch, source manifest and lockfile together; do not silently replace
the pinned Host with an unreviewed working tree. Run the SDK compatibility tests,
typecheck, build and real local Host E2E after any change. An SDK-only fix is
insufficient: the Host must also decode CBOR and negotiate Agent preparation.
