/** Local-only acceptance infrastructure. The official UniDocs runtime provides
 * real Platform, CAS, tenant portal and opaque View iframe; only local admin
 * membership is seeded directly. Poster registration uses public Admin APIs. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { collectSBlobRefs, decodeSValue } from '@unidocs/svalue-codec';
import { localDocumentTypesForFingerprint, registrationArtifacts, registrationFingerprint, registerPoster, rememberLocalDocumentType, selectLocalDocumentType, type LocalRegistrationState } from './register.ts';
import { readTextRuntime, workerArtifactDigest } from './build-text-runtime.ts';
import { resolveLocalModelConfiguration, type LocalModelFixture } from './local-model-config.ts';
import { localTlsNetworkWorker, startLocalTlsBridge, type LocalTlsBridge } from './local-tls.ts';
import { startFoodCatalogService } from './food-catalog-service.ts';

const ROOT = resolve(import.meta.dirname, '..');
interface LocalRuntime {
  stackFixture: unknown;
  capabilityFixture: unknown;
  mf: Pick<Miniflare, 'getD1Database'>;
  urls: { portal: string; portalBundles: string; edge: string };
  dispose(): Promise<void>;
}
interface PrivateState { platformKey?: string; operatorKey?: string; stackFixture?: unknown; capabilityFixture?: unknown }
export interface PosterRegistration {
  documentType: string;
  documentId: string;
  tenantId: string;
  contractIdx: number;
  urls: { portal: string; bundles: string; operator: string; cas: string };
  checks: string[];
  /** External model configuration; an explicit local fixture always reports false. */
  modelConfigured: boolean;
  modelMode?: 'configured' | 'unconfigured' | 'local-test-fixture';
  localModelFixture?: { provider: 'anthropic'; model: LocalModelFixture['model'] };
  artifactHashes: { view: string; card: string; worker: string; initialSnapshot: string };
  foodCatalog?: { id: 'food-dining-v1'; manifestSha256: string; viewBundleId: string };
  localTls?: { mode: 'self-signed-loopback'; certificateSha256: string; origins: { portal: string; bundles: string; cas: string } };
  previousDocumentTypes?: string[];
  compatibleV1DocumentTypes?: string[];
  compatibleV2DocumentTypes?: string[];
  compatibleV3DocumentTypes?: string[];
}
export interface LocalStackOptions { unidocs?: string; output?: string; portOffset?: number; https?: boolean; includeLegacyV1?: boolean; includeLegacyV2?: boolean; includeLegacyV3?: boolean; localModelFixture?: LocalModelFixture }

async function optionalJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw error; }
}
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

export async function startPosterStack(options: LocalStackOptions = {}): Promise<{
  registration: PosterRegistration; output: string; dispose(): Promise<void>;
}> {
  const unidocs = resolve(options.unidocs ?? process.env.UNIDOCS_ROOT ?? join(ROOT, '.local/upstream/unidocs'));
  try { await access(join(unidocs, 'stacks/unidocs-cloudflare/local/runtime.mjs')); }
  catch (cause) { throw new Error('Local UniDocs Host is missing. Run pnpm prepare:host, or set UNIDOCS_ROOT to a prepared compatible checkout.', { cause }); }
  if (unidocs === join(ROOT, '.local/upstream/unidocs')) {
    // Keep the default integration tied to its recorded Host baseline and patch.
    await promisify(execFile)(process.execPath, [join(ROOT, 'scripts/prepare-local-host.mjs'), '--check'], { cwd: ROOT, windowsHide: true });
  }
  const output = resolve(options.output ?? join(ROOT, '.local/dev'));
  const offset = options.portOffset ?? Number(process.env.POSTER_PORT_OFFSET ?? 0);
  assert(Number.isSafeInteger(offset) && offset >= 0 && offset <= 30000, 'Invalid POSTER_PORT_OFFSET');
  assert(options.https !== undefined || process.env.POSTER_LOCAL_HTTPS === undefined || ['0', '1'].includes(process.env.POSTER_LOCAL_HTTPS), 'Invalid POSTER_LOCAL_HTTPS');
  const https = options.https ?? process.env.POSTER_LOCAL_HTTPS === '1';
  const ports = { miniflare: 31087 + offset, admin: 31092 + offset, mockOidc: 31093 + offset,
    edge: 31094 + offset, portal: 8895 + offset, portalBundles: 8896 + offset };
  const operatorPort = 8897 + offset, operatorUrl = `http://127.0.0.1:${operatorPort}`;
  await mkdir(output, { recursive: true });
  const { startLocalRuntime, readDevVars } = await import(pathToFileURL(join(unidocs, 'stacks/unidocs-cloudflare/local/runtime.mjs')).href);
  const { mintSeedSession, seedPortalCatalog } = await import(pathToFileURL(join(unidocs, 'stacks/unidocs-cloudflare/local/portal-seed.mjs')).href);
  const privateFile = join(output, 'private-state.json');
  const saved = await optionalJson<PrivateState>(privateFile, {});
  const key = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const platformKey = saved.platformKey ?? key(), operatorKey = saved.operatorKey ?? key();
  let platform: LocalRuntime | undefined, operator: Miniflare | undefined, tls: LocalTlsBridge | undefined;
  let foodCatalog: Awaited<ReturnType<typeof startFoodCatalogService>> | undefined;
  const httpsOrigins = { portal: `https://127.0.0.1:${ports.portal + 20000}`, portalBundles: `https://127.0.0.1:${ports.portalBundles + 20000}`,
    cas: `https://127.0.0.1:${ports.edge + 20000}` };
  const dispose = async () => {
    const failures: unknown[] = [];
    for (const close of [() => operator?.dispose(), () => platform?.dispose(), () => tls?.dispose(), () => foodCatalog?.dispose()]) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Local stack cleanup failed');
  };
  try {
    foodCatalog = await startFoodCatalogService(join(ROOT, 'artifacts/food-dining-v1.poster-assets.zip'));
    if (https) tls = await startLocalTlsBridge([
      { origin: httpsOrigins.portal, upstreamPort: ports.portal }, { origin: httpsOrigins.portalBundles, upstreamPort: ports.portalBundles },
      { origin: httpsOrigins.cas, upstreamPort: ports.edge },
    ]);
    platform = await startLocalRuntime({ docTypes: [], services: ['portal'], ports,
      stackFixture: saved.stackFixture, capabilityFixture: saved.capabilityFixture,
      persistPath: join(output, 'persistence'), bundleDirectory: join(output, 'platform-bundles'), tenantDevSession: true,
      bindingOverrides: { portal: { PORTAL_OPERATOR_SIGNING_KEY: platformKey, PORTAL_TENANT_DEV_SESSION: 'true',
        VIEW_CATALOG_ORIGIN: foodCatalog.origin, VIEW_CATALOG_TOKEN: foodCatalog.token } },
      ...(tls ? { portalHttps: { ...httpsOrigins, trustedCertificates: tls.networkService.network.tlsOptions.trustedCertificates } } : {}),
    }) as LocalRuntime;
    if (tls) assert(platform.urls.portal === httpsOrigins.portal && platform.urls.portalBundles === httpsOrigins.portalBundles && platform.urls.edge === httpsOrigins.cas,
      'Local Host does not support the explicit HTTPS gateway configuration; prepare the compatible Host patch');
    await writeFile(privateFile, JSON.stringify({ platformKey, operatorKey, stackFixture: platform.stackFixture, capabilityFixture: platform.capabilityFixture }), { mode: 0o600 });
    await seedPortalCatalog(platform, { types: [] });
    const session = await mintSeedSession(await platform.mf.getD1Database('DB', 'unidocs-portal')) as { token: string; csrf: string };
    const assets = await registrationArtifacts(ROOT), admin = platform.urls.portal;
    const fingerprint = registrationFingerprint(assets);
    const legacyInstallations = await Promise.all(([1, 2, 3] as const).map(async version => {
      const artifacts = await registrationArtifacts(ROOT, version);
      return { version, artifacts, fingerprint: registrationFingerprint(artifacts),
        include: version === 1 ? options.includeLegacyV1 : version===2 ? options.includeLegacyV2 : options.includeLegacyV3, createdType: undefined as string | undefined, types: [] as string[] };
    }));
    const pendingFile = join(output, 'registration-state.json');
    let registrationState = await optionalJson<LocalRegistrationState>(pendingFile, {});
    // Keep the previous launch's URL and bundle identities before replacing the
    // convenient current-registration file. Old documents and bundles stay in CAS.
    const historyDirectory = join(output, 'registrations');
    await mkdir(historyDirectory, { recursive: true });
    const previousRegistration = await optionalJson<PosterRegistration | null>(join(output, 'registration.json'), null);
    if (previousRegistration) {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(previousRegistration.documentType)) throw new Error('Invalid previous local document type');
      await writeFile(join(historyDirectory, `${previousRegistration.documentType}.json`), JSON.stringify(previousRegistration, null, 2) + '\n');
    }
    const common = { dryRun: false, internalName: 'Poster · 创意市集', admin, session: session.token, csrf: session.csrf };
    for (const legacy of legacyInstallations) if (legacy.include && !selectLocalDocumentType(registrationState, legacy.fingerprint)) {
      const installed = await registerPoster({ ...common, internalName: `Poster v${legacy.version} · 兼容与迁移`, phase: 'assets' }, legacy.artifacts, fetch, async id => {
        registrationState = rememberLocalDocumentType(registrationState, legacy.fingerprint, id);
        await writeFile(pendingFile, JSON.stringify(registrationState, null, 2) + '\n');
      });
      legacy.createdType = installed.documentType;
    }
    const documentType = selectLocalDocumentType(registrationState, fingerprint);
    const installed = await registerPoster({ ...common, phase: 'assets', documentType }, assets, fetch, async id => {
      registrationState = rememberLocalDocumentType(registrationState, fingerprint, id);
      await writeFile(pendingFile, JSON.stringify(registrationState, null, 2) + '\n');
    });
    if (!installed.viewBundleId) throw new Error('Installed Poster View has no catalog approval identity');
    foodCatalog.approve({ documentType: installed.documentType, viewBundleId: installed.viewBundleId });
    // Verify every installed legacy contract before it enters the Worker's map.
    // A ledger match alone cannot authorize an unknown or changed Host contract.
    const documentTypeVersions: Record<string, 1 | 2 | 3 | 4> = { [installed.documentType]: 4 };
    for (const legacy of legacyInstallations) {
      legacy.types = localDocumentTypesForFingerprint(registrationState, legacy.fingerprint);
      for (const type of legacy.types) {
        const legacyInstalled = await registerPoster({ ...common, phase: 'assets', documentType: type, requireExistingExactContract: true }, legacy.artifacts);
        if (!legacyInstalled.viewBundleId) throw new Error('Installed Poster View has no catalog approval identity');
        if (Object.hasOwn(documentTypeVersions, type)) throw new Error('Poster registration has conflicting schema identities');
        foodCatalog.approve({ documentType: legacyInstalled.documentType, viewBundleId: legacyInstalled.viewBundleId });
        documentTypeVersions[type] = legacy.version;
      }
    }
    const modelConfiguration = await resolveLocalModelConfiguration(options.localModelFixture, process.env,
      () => readDevVars(join(ROOT, 'packages/poster-operator/.dev.vars')) as Promise<Record<string, string>>);
    const modelBindings = modelConfiguration.bindings;
    const workerPath = join(ROOT, 'packages/poster-operator/dist/worker/worker.js');
    const workerDigest = await workerArtifactDigest(ROOT);
    const operatorWorker = {
      modules: [{ type: 'ESModule' as const, path: workerPath },...(await readTextRuntime(ROOT)).map(record=>({type:'CompiledWasm' as const,path:join(ROOT,'packages/poster-operator/dist/worker',record.file)}))], modulesRoot: ROOT,
      compatibilityDate: '2026-08-18', compatibilityFlags: ['nodejs_compat'],
      bindings: { ...modelBindings, OPERATOR_SIGNING_KEY: operatorKey, PLATFORM_ORIGIN: admin,
        POSTER_DOCUMENT_TYPE_VERSIONS: JSON.stringify(documentTypeVersions) },
      durableObjects: { POSTER_AGENT_SESSION: { className: 'PosterAgentSession', useSQLite: true } },
    };
    operator = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: operatorPort,
      resourcePersistencePath: join(output, 'operator-persistence'),
      ...(tls ? { workers: [{ ...operatorWorker, outboundService: 'poster-local-tls-network' }, localTlsNetworkWorker(tls)] } : operatorWorker),
    }));
    await operator.ready;
    const enabled = await registerPoster({ ...common, phase: 'operator', documentType: installed.documentType, operatorUrl }, assets);
    assert.equal(enabled.enabled, true);
    // An explicitly requested fresh fixture installation is allowed to enable
    // its type. Existing (possibly manually disabled) types retain their state.
    for (const legacy of legacyInstallations) for (const type of legacy.types) {
      await registerPoster({ ...common, phase: 'operator', documentType: type, operatorUrl,
        requireExistingExactContract: type !== legacy.createdType }, legacy.artifacts);
    }
    const tenantSession = await fetch(`${admin}/portal/auth/session`);
    assert.equal(tenantSession.status, 200);
    const cookies = tenantSession.headers.getSetCookie().map(cookie => cookie.split(';')[0]!);
    const cookie = cookies.join('; '), csrf = cookies.find(value => value.startsWith('__Host-unidocs_tenant_csrf='))?.split('=')[1];
    assert(csrf, 'Local tenant session must issue a CSRF token');
    const types = await fetch(`${admin}/api/v1/tenants/t-local/document-types`, { headers: { cookie } });
    assert.equal(types.status, 200);
    const catalog = await types.json() as { items: { documentType: string }[] };
    assert(catalog.items.some(item => item.documentType === installed.documentType));
    const created = await fetch(`${admin}/api/v1/tenants/t-local/documents`, { method: 'POST', headers: {
      cookie, 'content-type': 'application/json', origin: admin, 'x-csrf-token': csrf, 'idempotency-key': crypto.randomUUID(),
    }, body: JSON.stringify({ documentType: installed.documentType, name: '秋日创意市集 · Poster MVP' }) });
    assert.equal(created.status, 201, await created.clone().text());
    const document = await created.json() as { documentId: string; currentVersionIdx: number };
    assert.equal(document.currentVersionIdx, 0);
    const snapshot = await fetch(`${admin}/api/v1/tenants/t-local/documents/${document.documentId}/versions/0/snapshot`, { headers: { cookie } });
    assert.equal(snapshot.status, 200);
    const bytes = new Uint8Array(await snapshot.arrayBuffer());
    assert.deepEqual(bytes, assets.initialBytes);
    assert.equal(Object.keys(collectSBlobRefs(decodeSValue(bytes))).length, 0);
    const registration: PosterRegistration = { documentType: installed.documentType, documentId: document.documentId, tenantId: 't-local', contractIdx: assets.contractIdx,
      urls: { portal: admin, bundles: platform.urls.portalBundles, operator: operatorUrl, cas: platform.urls.edge },
      checks: ['real contract 0 registration', 'Type Card/View ZIP install', 'ES256 discovery and signed probe', 'type enablement', 'tenant catalog', 'tenant document creation', 'CAS-backed initial snapshot with zero SBlobs'],
      modelConfigured: modelConfiguration.modelConfigured, modelMode: modelConfiguration.mode,
      ...(modelConfiguration.fixture ? { localModelFixture: modelConfiguration.fixture } : {}),
      artifactHashes: { view: hash(assets.view), card: hash(assets.card), worker: workerDigest, initialSnapshot: hash(bytes) },
      foodCatalog: { id: 'food-dining-v1', manifestSha256: foodCatalog.manifestSha256, viewBundleId: installed.viewBundleId },
      ...(tls ? { localTls: { mode: 'self-signed-loopback' as const, certificateSha256: hash(tls.certificate),
        origins: { portal: admin, bundles: platform.urls.portalBundles, cas: platform.urls.edge } } } : {}),
      previousDocumentTypes: (registrationState.history ?? []).map(entry => entry.documentType).filter(id => id !== installed.documentType),
      compatibleV1DocumentTypes: legacyInstallations[0].types,
      compatibleV2DocumentTypes: legacyInstallations[1].types,
      compatibleV3DocumentTypes: legacyInstallations[2].types,
    };
    await writeFile(join(output, 'registration.json'), JSON.stringify(registration, null, 2) + '\n');
    await writeFile(join(historyDirectory, `${installed.documentType}.json`), JSON.stringify(registration, null, 2) + '\n');
    return { registration, output, dispose };
  } catch (error) {
    try { await dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Local stack startup and cleanup failed'); }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const stack = await startPosterStack();
  console.log(JSON.stringify(stack.registration, null, 2));
  console.log(`READY: ${stack.registration.urls.portal}/portal/#/d/${stack.registration.documentId}`);
  try {
    await new Promise<void>(done => { process.once('SIGINT', done); process.once('SIGTERM', done); process.stdin.once('data', done); });
  } finally { await stack.dispose(); }
}
