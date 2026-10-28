import { createOperatorAgentSessionClass } from '@unidocs/operator-cloudflare';
import { createLlmProvider, type LlmProviderEnv } from '@unidocs/agent-runtime';
import { createPosterAgentKind, POSTER_CONTRACT_IDX } from '@unidocs/doctype-poster';
import { posterOperatorHttp, type PosterOperatorBindings } from './http.js';
import { POSTER_OPERATOR_ID } from './identity.js';

export const PosterAgentSession = createOperatorAgentSessionClass({
  subject: `agent:${POSTER_OPERATOR_ID}`,
  declaredOperatorId: POSTER_OPERATOR_ID,
  kind: createPosterAgentKind,
  provider: (env: LlmProviderEnv) => createLlmProvider(env),
  documentContractIdx: POSTER_CONTRACT_IDX,
});
export type PosterAgentSession = InstanceType<typeof PosterAgentSession>;

export default {
  async fetch(request: Request, env: PosterOperatorBindings): Promise<Response> {
    return await posterOperatorHttp(request, env) ?? new Response(null, { status: 404 });
  },
};
