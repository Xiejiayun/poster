import { createOperatorHttp, createPlatformClient, type SessionKey } from '@unidocs/agent-operator-core';
import { POSTER_CONTRACT_IDX, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { agentCredential, type AgentSessionEnv } from '@unidocs/operator-cloudflare';
import { POSTER_OPERATOR_ID } from './identity.js';

export type PosterOperatorBindings = AgentSessionEnv & PosterWorkerEnv & {
  /** Exact Admin-verified immutable document type IDs mapped to their schema version. */
  readonly POSTER_DOCUMENT_TYPE_VERSIONS?: string;
};

export async function assertKnownPosterDocument(env: PosterOperatorBindings, key: SessionKey): Promise<PosterSchemaVersion> {
  let types: unknown;
  try { types = JSON.parse(env.POSTER_DOCUMENT_TYPE_VERSIONS ?? 'null'); }
  catch { throw new Error('Poster document type version map is not configured'); }
  if (!types || typeof types !== 'object' || Array.isArray(types) || !Object.keys(types).length
    || Object.entries(types).some(([type, version]) => !/^[a-z][a-z0-9-]{0,63}$/.test(type) || ![1, 2, 3, 4].includes(version))) {
    throw new Error('Poster document type version map is not configured');
  }
  // The official Agent read is available before a claim and signs this request
  // with the same Operator identity as the session. A shared operator URL does
  // not establish that an older registration has a compatible contract.
  const platform = createPlatformClient({
    origin: env.PLATFORM_ORIGIN ?? '',
    credential: () => agentCredential(env, POSTER_OPERATOR_ID),
    fetch: request => env.PLATFORM_SERVICE ? env.PLATFORM_SERVICE.fetch(request) : fetch(request),
  });
  const document = await platform.getDocument(key.tenantId, key.documentId);
  if (!Object.hasOwn(types, document.documentType)) throw new Error('Unsupported Poster document type');
  return (types as Record<string, PosterSchemaVersion>)[document.documentType];
}

/** Discovery, ES256 probe and webhook verification belong to the shared SDK. */
export function posterOperatorHttp(request: Request, env: PosterOperatorBindings): Promise<Response | null> {
  return createOperatorHttp({
    declaredOperatorId: POSTER_OPERATOR_ID,
    displayName: 'Poster Operator',
    documentContractIdxs: [POSTER_CONTRACT_IDX],
    hmacKeyHex: undefined,
    signingKeyPkcs8: env.OPERATOR_SIGNING_KEY,
    platformOrigin: env.PLATFORM_ORIGIN,
    async notify(key, event) {
      await assertKnownPosterDocument(env, key);
      const namespace = env.POSTER_AGENT_SESSION;
      const stub = namespace.get(namespace.idFromName(`${key.tenantId}:${key.documentId}`));
      await stub.notify(key, event);
    },
  })(request);
}
