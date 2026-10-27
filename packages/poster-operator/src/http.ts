import { createOperatorHttp } from '@unidocs/agent-operator-core';
import { POSTER_CONTRACT_IDX } from '@unidocs/doctype-poster';
import type { AgentSessionEnv } from '@unidocs/operator-cloudflare';
import { POSTER_OPERATOR_ID } from './identity.js';

export type PosterOperatorBindings = AgentSessionEnv & PosterWorkerEnv;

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
      const namespace = env.POSTER_AGENT_SESSION;
      const stub = namespace.get(namespace.idFromName(`${key.tenantId}:${key.documentId}`));
      await stub.notify(key, event);
    },
  })(request);
}
