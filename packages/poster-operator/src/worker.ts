import { createOperatorAgentSessionClass, createSqlSessionStore } from '@unidocs/operator-cloudflare';
import type { SessionKey } from '@unidocs/agent-operator-core';
import type { OperatorWebhookRequest } from '@unidocs/protocol-platform';
import { createLlmProvider, type LlmProviderEnv } from '@unidocs/agent-runtime';
import { createPosterAgentKind, POSTER_CONTRACT_IDX } from '@unidocs/doctype-poster';
import { assertKnownPosterDocument, posterOperatorHttp, type PosterOperatorBindings } from './http.js';
import { POSTER_OPERATOR_ID } from './identity.js';

const BasePosterAgentSession = createOperatorAgentSessionClass({
  subject: `agent:${POSTER_OPERATOR_ID}`,
  declaredOperatorId: POSTER_OPERATOR_ID,
  kind: createPosterAgentKind,
  provider: (env: LlmProviderEnv) => createLlmProvider(env),
  documentContractIdx: POSTER_CONTRACT_IDX,
});

export class PosterAgentSession extends BasePosterAgentSession {
  readonly #posterEnv: PosterOperatorBindings;
  readonly #sessionStore: ReturnType<typeof createSqlSessionStore>;

  constructor(ctx: DurableObjectState, env: PosterOperatorBindings) {
    super(ctx, env);
    this.#posterEnv = env;
    // Reuse the SDK's public store reader, including its idempotent schema
    // initialization, rather than coupling this guard to its private SQL table.
    this.#sessionStore = createSqlSessionStore({ sql: ctx.storage.sql, transaction: fn => ctx.storage.transactionSync(fn) });
  }

  override async notify(key: SessionKey, event: OperatorWebhookRequest): Promise<void> {
    await assertKnownPosterDocument(this.#posterEnv, key);
    await super.notify(key, event);
  }

  override async alarm(): Promise<void> {
    const key = this.#sessionStore.currentKey();
    if (!key) return;
    // Pending rounds may predate this deployment. Preserve their stored state,
    // but do not claim, decode or execute an unknown registration in this build.
    await assertKnownPosterDocument(this.#posterEnv, key);
    await super.alarm();
  }
}

export default {
  async fetch(request: Request, env: PosterOperatorBindings): Promise<Response> {
    return await posterOperatorHttp(request, env) ?? new Response(null, { status: 404 });
  },
};
