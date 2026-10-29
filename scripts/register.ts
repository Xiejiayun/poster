import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { zipSync, unzipSync } from "fflate";
import { encodeSValue, collectSBlobRefs } from "@unidocs/svalue-codec";
import { documentSnapshotContentType, type SValue } from "@unidocs/protocol";

function validateBundlePath(path: string): string {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes(':') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid relative bundle path');
  return path;
}

const ROOT = resolve(import.meta.dirname, "..");
/** Match unchanged main; never inherit larger candidate-SDK package limits. */
export const posterViewBundleLimits = Object.freeze({ archiveBytes:8*1024*1024, fileBytes:4*1024*1024, expandedBytes:32*1024*1024, entries:512 });
export interface RegisterOptions { phase: "assets" | "operator"; dryRun: boolean; admin?: string; session?: string; csrf?: string; operatorUrl?: string; documentType?: string; internalName: string; schemaVersion?: 1 | 2 | 3 | 4; requireExistingExactContract?: boolean; }
export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): RegisterOptions {
  const options: RegisterOptions = { phase: "assets", dryRun: false, internalName: "Poster", schemaVersion: 4, admin: env.UNIDOCS_ADMIN_ORIGIN, session: env.UNIDOCS_ADMIN_SESSION, csrf: env.UNIDOCS_ADMIN_CSRF };
  const names = { "--admin": "admin", "--session": "session", "--csrf": "csrf", "--operator-url": "operatorUrl", "--document-type": "documentType", "--internal-name": "internalName", "--phase": "phase" } as const;
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!; if (flag === "--dry-run") { options.dryRun = true; continue; }
    if (flag === '--schema-version') {
      const version = Number(argv[++index]); if (version !== 1 && version !== 2 && version !== 3 && version !== 4) throw new Error('--schema-version must be 1, 2, 3 or 4');
      options.schemaVersion = version; continue;
    }
    const name = names[flag as keyof typeof names]; if (!name) throw new Error(`Unknown flag: ${flag}`);
    const value = argv[++index]; if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    (options as unknown as Record<string, string | boolean>)[name] = value;
  }
  if (!["assets", "operator"].includes(options.phase)) throw new Error("--phase must be assets or operator");
  if (options.documentType && !/^[a-z][a-z0-9-]{0,63}$/.test(options.documentType)) throw new Error("Invalid --document-type");
  if (!options.dryRun) {
    for (const name of ["admin", "session", "csrf"] as const) if (!options[name]) throw new Error(`Missing ${name}; use --${name} or UNIDOCS_ADMIN_${name === "admin" ? "ORIGIN" : name.toUpperCase()}`);
    if (options.phase === "operator" && (!options.documentType || !options.operatorUrl)) throw new Error("Operator phase requires --document-type and --operator-url");
  }
  for (const value of [options.admin, options.operatorUrl]) if (value) {
    const url = new URL(value); if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error("Endpoint must be HTTPS or a local development origin, without URL credentials");
  }
  return options;
}

export interface RegistrationArtifacts { contractIdx: number; snapshotSchema: unknown; locationSchema: unknown; initialBytes: Uint8Array; card: Uint8Array; view: Uint8Array; }
export interface LocalRegistrationIdentity { fingerprint: string; documentType: string }
export interface LocalRegistrationState { fingerprint?: string; documentType?: string; history?: LocalRegistrationIdentity[] }
function localRegistrationIdentities(state: LocalRegistrationState): LocalRegistrationIdentity[] {
  if (!state || typeof state !== 'object' || Array.isArray(state) || (state.history !== undefined && !Array.isArray(state.history))) throw new Error('Invalid local registration state; preserve the file and inspect it before retrying');
  const entries: LocalRegistrationIdentity[] = [];
  if (state.fingerprint !== undefined || state.documentType !== undefined) entries.push({ fingerprint: state.fingerprint!, documentType: state.documentType! });
  entries.push(...(state.history ?? []));
  for (const entry of entries) if (!entry || typeof entry.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(entry.fingerprint) || typeof entry.documentType !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(entry.documentType)) throw new Error('Invalid local registration identity; preserve the file and inspect it before retrying');
  return entries;
}
/** A changed schema gets another local type. Never overwrite an immutable contract. */
export function selectLocalDocumentType(state: LocalRegistrationState, fingerprint: string): string | undefined {
  return localRegistrationIdentities(state).find(entry => entry.fingerprint === fingerprint)?.documentType;
}
/** Compatibility is opt-in by exact immutable contract/initial-state identity.
 * Older unknown contracts keep their existing View and are never guessed. */
export function localDocumentTypesForFingerprint(state: LocalRegistrationState, fingerprint: string): string[] {
  return [...new Set(localRegistrationIdentities(state).filter(entry => entry.fingerprint === fingerprint).map(entry => entry.documentType))];
}
export function rememberLocalDocumentType(state: LocalRegistrationState, fingerprint: string, documentType: string): LocalRegistrationState {
  const current = { fingerprint, documentType };
  localRegistrationIdentities(current);
  const seen = new Set([documentType]);
  const history = localRegistrationIdentities(state).filter(entry => {
    if (seen.has(entry.documentType)) return false;
    seen.add(entry.documentType); return true;
  });
  return { ...current, history };
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function registrationFingerprint(artifacts: Pick<RegistrationArtifacts, 'snapshotSchema' | 'locationSchema' | 'initialBytes'>): string {
  // Preserve the ordering used by the original local registration ledger.
  return digest(Buffer.from(JSON.stringify([artifacts.snapshotSchema, artifacts.locationSchema]) + digest(artifacts.initialBytes)));
}
export async function registrationArtifacts(root = ROOT, schemaVersion: 1 | 2 | 3 | 4 = 4): Promise<RegistrationArtifacts> {
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3 && schemaVersion !== 4) throw new Error('Unsupported Poster registration schema version');
  const contract = await import(pathToFileURL(join(root, "packages/doctype-poster/dist/index.js")).href);
  const initial = await contract.initialPosterSnapshot(schemaVersion) as SValue, initialBytes = Uint8Array.from(encodeSValue(initial));
  if ((initial as { schemaVersion?: unknown }).schemaVersion !== schemaVersion) throw new Error('Built initial snapshot does not match the requested schema version');
  if (initialBytes.length > 65_536 || Object.keys(collectSBlobRefs(initial)).length) throw new Error("Initial snapshot must be <=64 KiB and contain zero SBlobs");
  const cardDirectory = join(root, "packages/view-poster/type-card"), cardFiles: Record<string, Uint8Array> = {};
  for (const name of ["unidocs-type-card.json", "icon.svg", "sample.png"]) cardFiles[name] = await readFile(join(cardDirectory, name));
  const card = zipSync(cardFiles, { level: 0, mtime: new Date("2026-01-01T00:00:00Z") });
  const directory = join(root, "artifacts/view"), files: Record<string, Uint8Array> = {};
  const inventory = JSON.parse(await readFile(join(root, "artifacts/view-assets.json"), "utf8")) as { assets: { path: string; byteSize: number; contentType: string; sha256: string }[] };
  const expected = new Map(inventory.assets.map(asset => [asset.path, asset]));
  async function visit(path: string): Promise<void> {
    for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(path, entry.name); if (entry.isDirectory()) { await visit(full); continue; }
      const name = validateBundlePath(relative(directory, full).replaceAll("\\", "/")), bytes = await readFile(full), identity = expected.get(name);
      if (!identity || identity.byteSize !== bytes.length || identity.sha256 !== digest(bytes)) throw new Error(`View artifact does not match build inventory: ${name}`);
      if (bytes.length > posterViewBundleLimits.fileBytes) throw new Error(`View file exceeds byte limit: ${name}`);
      files[name] = bytes;
      expected.delete(name);
    }
  }
  await visit(directory);
  if (expected.size || !files["interactive.html"] || !files["thumbnail.html"]) throw new Error("View build is incomplete");
  // `capabilities` 必须进 manifest，而不是只在 `initialize` 里回应：Host 要在渲染
  // ViewHost 之前就知道，否则来不及决定依赖数组里放不放 `versionIdx`，于是每次保存
  // 仍然重建整个 iframe。握手只是第二道确认。
  files["unidocs-view.json"] = new TextEncoder().encode(JSON.stringify({ protocol: "unidocs-view-bundle/v1", entrypoints: { interactive: "interactive.html", thumbnail: "thumbnail.html" }, supportedDocumentContractIdxs: [contract.POSTER_CONTRACT_IDX], capabilities: { inPlaceVersionUpdates: true, prepareForAgent: true } }));
  if (Object.keys(files).length > posterViewBundleLimits.entries || Object.values(files).reduce((total, bytes) => total + bytes.length, 0) > posterViewBundleLimits.expandedBytes) throw new Error("View exceeds archive resource limits");
  // Compress the script-embedded fonts within the ordinary upload budget.
  // Bundle identity remains over plain files, independent of ZIP encoding.
  const view = zipSync(files, { level: 6, mtime: new Date("2026-01-01T00:00:00Z") });
  if (view.length > posterViewBundleLimits.archiveBytes) throw new Error("View ZIP exceeds upload byte limit");
  const snapshotSchema = contract.posterSnapshotSchemaForVersion(schemaVersion);
  const locationSchema = contract.posterLocationSchemaForVersion(schemaVersion);
  if (!snapshotSchema || !locationSchema) throw new Error('The requested immutable contract is unavailable in this build');
  return { contractIdx: contract.POSTER_CONTRACT_IDX, snapshotSchema, locationSchema, initialBytes, card, view };
}

const canonical = (value: unknown): string => value && typeof value === "object" ? Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}` : JSON.stringify(value);
function installedBundle(bytes: Uint8Array, manifestPath: string, documentType: string): Uint8Array {
  const files = unzipSync(bytes), source = files[manifestPath];
  if (!source) throw new Error(`Bundle is missing ${manifestPath}`);
  const manifest = JSON.parse(new TextDecoder().decode(source));
  if (manifest.documentType !== undefined && manifest.documentType !== documentType) throw new Error("Bundle belongs to another document type");
  files[manifestPath] = new TextEncoder().encode(JSON.stringify({ ...manifest, documentType }));
  return zipSync(files, { level: manifestPath === "unidocs-view.json" ? 6 : 0, mtime: new Date("2026-01-01T00:00:00Z") });
}
type ApiBody = Record<string, any>;
export async function registerPoster(options: RegisterOptions, artifacts: RegistrationArtifacts, fetcher: typeof fetch = fetch, recordType: (id: string) => Promise<void> = async () => {}): Promise<{ documentType: string; phase: string; enabled: boolean }> {
  if (options.dryRun) throw new Error("Dry run must not call the Admin API");
  const api = async (path: string, settings: { method?: string; json?: unknown; zip?: Uint8Array; query?: Record<string, string>; etag?: string; accept?: number[] } = {}): Promise<ApiBody> => {
    const method = settings.method ?? "GET", url = new URL(path, options.admin), headers: Record<string, string> = { cookie: `__Host-unidocs_admin=${options.session}` };
    if (method !== "GET") { headers.origin = new URL(options.admin!).origin; headers["x-csrf-token"] = options.csrf!; headers["idempotency-key"] = randomUUID(); }
    if (settings.etag) headers["if-match"] = settings.etag;
    if (settings.json !== undefined) headers["content-type"] = "application/json";
    if (settings.zip) headers["content-type"] = "application/zip";
    for (const [key, value] of Object.entries(settings.query ?? {})) url.searchParams.set(key, value);
    const response = await fetcher(url, { method, headers, body: settings.zip ? Uint8Array.from(settings.zip).buffer : settings.json === undefined ? undefined : JSON.stringify(settings.json), redirect: "error", signal: AbortSignal.timeout(120_000) });
    const body = response.headers.get("content-type")?.includes("json") ? await response.json() as ApiBody : {};
    if (!(settings.accept ?? [200]).includes(response.status)) throw new Error(`Admin ${method} ${path} failed (${response.status}): ${body.error?.code ?? "unknown"} ${body.error?.message ?? ""}${body.error?.details ? ` ${JSON.stringify(body.error.details).slice(0, 2000)}` : ""}`);
    return body;
  };
  let documentType = options.documentType;
  if (options.requireExistingExactContract && !documentType) throw new Error('Compatibility installation requires an existing document type');
  if (!documentType) {
    if (options.phase !== "assets") throw new Error("Register assets before the Operator");
    documentType = (await api("/admin/api/v1/document-types", { method: "POST", json: { internalName: options.internalName }, accept: [200, 201] })).documentType;
  }
  if (!documentType || !/^[a-z][a-z0-9-]{0,63}$/.test(documentType)) throw new Error("Admin returned an invalid document type");
  await recordType(documentType);
  const path = `/admin/api/v1/document-types/${documentType}`;
  let current = await api(path);
  if (!current.latestDocumentContract) {
    if (options.requireExistingExactContract) throw new Error('Compatibility installation requires an existing immutable contract');
    if (options.phase !== "assets" || artifacts.contractIdx !== 0) throw new Error("Document contract must be registered first");
    const appended = await api(`${path}/document-contracts`, { method: "POST", json: { formatVersion: 1, snapshot: { schema: artifacts.snapshotSchema }, location: { schema: artifacts.locationSchema }, initialSnapshot: { bytes: Buffer.from(artifacts.initialBytes).toString("base64"), contentType: documentSnapshotContentType(documentType) }, reason: "Poster native contract" }, accept: [200, 201] });
    if (appended.documentContractIdx !== artifacts.contractIdx) throw new Error("Registered contract revision does not match the Worker and View");
    current = await api(path);
  }
  if (current.latestDocumentContract?.documentContractIdx !== artifacts.contractIdx) throw new Error('Latest Poster contract is unsupported; preserve the installed View and Operator');
  const existing = await api(`${path}/document-contracts/${artifacts.contractIdx}`);
  if (canonical(existing.snapshot?.schema) !== canonical(artifacts.snapshotSchema) || canonical(existing.location?.schema) !== canonical(artifacts.locationSchema)) throw new Error("Existing Poster contract differs; append an explicitly versioned contract before upgrading");
  if (typeof existing.initialSnapshot?.bytes !== 'string' || existing.initialSnapshot.contentType !== documentSnapshotContentType(documentType)
    || !Buffer.from(existing.initialSnapshot.bytes, 'base64').equals(Buffer.from(artifacts.initialBytes))) throw new Error('Existing Poster initial snapshot differs; preserve the installed View and Operator');
  if (typeof current.etag !== 'string' || !current.etag) throw new Error('Document type has no concurrency token');
  if (options.phase === "assets") {
    // Bundle identities are globally unique, while candidates belong to one
    // document type. Bind the Admin-assigned ID before calculating that identity.
    const card = await api("/admin/api/v1/type-card-bundles", { method: "POST", zip: installedBundle(artifacts.card, "unidocs-type-card.json", documentType), query: { documentType, name: "Poster Type Card", description: "Poster package registration" }, accept: [200, 201, 409] });
    const view = await api("/admin/api/v1/view-bundles", { method: "POST", zip: installedBundle(artifacts.view, "unidocs-view.json", documentType), query: { documentType, name: `Poster View (contract ${artifacts.contractIdx})`, description: "Poster package registration" }, accept: [200, 201, 409] });
    const typeCardBundleId = card.typeCardBundleId ?? card.error?.details?.typeCardBundleId, viewBundleId = view.viewBundleId ?? view.error?.details?.viewBundleId;
    if (!typeCardBundleId || !viewBundleId) throw new Error("Bundle upload returned no content identity");
    // Keep the ETag whose contract was checked. Candidate uploads do not change
    // the type; concurrent contract/config changes must fail with HTTP 412.
    await api(path, { method: "PATCH", etag: current.etag, json: { typeCardBundleId, viewBundleId, reason: "Poster contract and View installed" } });
    return { documentType, phase: "assets", enabled: current.enabled === true };
  }
  if (!current.typeCardBundle || !current.viewBundle) throw new Error("Register the Type Card and View before the Operator");
  if (!options.operatorUrl) throw new Error("Missing Operator URL");
  const validation = await api("/admin/api/v1/operator-validations", { method: "POST", json: { baseUrl: options.operatorUrl, expectedDocumentType: documentType, expectedConfigEtag: null }, accept: [200, 201] });
  const operator = await api("/admin/api/v1/operators", { method: "POST", json: { validationId: validation.validationId, name: "Poster Operator", description: "Poster package registration" }, accept: [200, 201] });
  if (!operator.operatorId) throw new Error("Operator registration returned no identity");
  const enabled = options.requireExistingExactContract ? current.enabled === true : true;
  await api(path, { method: "PATCH", etag: current.etag, json: { builtinOperatorId: operator.operatorId, enabled, reason: "Verified Poster Operator installed" } });
  return { documentType, phase: "operator", enabled };
}

/** Only identities captured by this local ledger are eligible. Unknown types
 * are never contacted, and supported types may not append contracts or enable
 * a disabled installation during a compatibility upgrade. */
export async function upgradeCompatibleLocalTypes(state: LocalRegistrationState, artifacts: RegistrationArtifacts,
  options: Omit<RegisterOptions, 'phase' | 'documentType' | 'requireExistingExactContract'>, fetcher: typeof fetch = fetch): Promise<string[]> {
  const types = localDocumentTypesForFingerprint(state, registrationFingerprint(artifacts));
  for (const documentType of types) {
    await registerPoster({ ...options, phase: 'assets', documentType, requireExistingExactContract: true }, artifacts, fetcher);
    await registerPoster({ ...options, phase: 'operator', documentType, requireExistingExactContract: true }, artifacts, fetcher);
  }
  return types;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const options = parseArgs(process.argv.slice(2)), artifacts = await registrationArtifacts(ROOT, options.schemaVersion ?? 4);
  await mkdir(join(ROOT, "artifacts"), { recursive: true });
  await writeFile(join(ROOT, "artifacts/poster-type-card.zip"), artifacts.card); await writeFile(join(ROOT, "artifacts/poster-view.zip"), artifacts.view);
  if (options.dryRun) console.log(JSON.stringify({ phase: options.phase, contractIdx: artifacts.contractIdx, initialSnapshotBytes: artifacts.initialBytes.length, typeCardBytes: artifacts.card.length, viewBytes: artifacts.view.length }, null, 2));
  else {
    const statePath = join(ROOT, "artifacts/registration.json");
    const result = await registerPoster(options, artifacts, fetch, async documentType => { await writeFile(statePath, JSON.stringify({ documentType, phase: "pending", admin: options.admin }, null, 2) + "\n"); console.log(`Document type: ${documentType}`); });
    await writeFile(statePath, JSON.stringify(result, null, 2) + "\n"); console.log(JSON.stringify(result, null, 2));
  }
}
