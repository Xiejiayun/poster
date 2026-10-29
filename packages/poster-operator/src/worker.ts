import { createOperatorAgentSessionClass, createSqlSessionStore } from '@unidocs/operator-cloudflare';
import type { SessionKey } from '@unidocs/agent-operator-core';
import type { OperatorWebhookRequest } from '@unidocs/protocol-platform';
import { createLlmProvider } from '@unidocs/agent-runtime';
import { createPosterAgentKind, POSTER_CONTRACT_IDX, type PosterSchemaVersion } from '@unidocs/doctype-poster';
import { assertKnownPosterDocument, posterOperatorHttp, type PosterOperatorBindings } from './http.js';
import { POSTER_OPERATOR_ID } from './identity.js';
import { checkWorkerDocumentText, validateWorkerFontSources } from './text-runtime.js';
import { readBuiltinPhoto } from './bundled-resources.js';

const runtimeKey = Symbol('poster-schema-context');
interface PosterRuntime { registration?: { readonly key: SessionKey; readonly version: PosterSchemaVersion } }
type PosterRuntimeEnv = PosterOperatorBindings & { readonly [runtimeKey]: PosterRuntime };
const sameKey = (left: SessionKey, right: SessionKey) => left.tenantId === right.tenantId && left.documentId === right.documentId;

const BasePosterAgentSession = createOperatorAgentSessionClass({
  subject: `agent:${POSTER_OPERATOR_ID}`,
  declaredOperatorId: POSTER_OPERATOR_ID,
  kind: (context, env: PosterRuntimeEnv, key) => {
    const registration = env[runtimeKey].registration;
    if (!registration || !sameKey(registration.key, key)) throw new Error('Poster session has no verified document schema');
    return createPosterAgentKind(context, registration.version, {validateFontSources:validateWorkerFontSources},
      {loadPhoto:readBuiltinPhoto, checkV4Text:checkWorkerDocumentText});
  },
  provider: (env: PosterRuntimeEnv) => createLlmProvider(env),
  documentContractIdx: POSTER_CONTRACT_IDX,
});

export class PosterAgentSession extends BasePosterAgentSession {
  readonly #posterEnv: PosterOperatorBindings;
  readonly #sessionStore: ReturnType<typeof createSqlSessionStore>;
  readonly #runtime: PosterRuntime;

  constructor(ctx: DurableObjectState, env: PosterOperatorBindings) {
    // The SDK kind factory is synchronous. Give this instance its own context,
    // populated only by the trusted Platform read before notify/alarm can run.
    // No registration decision is shared between Durable Object instances.
    const runtime: PosterRuntime = {};
    super(ctx, { ...env, [runtimeKey]: runtime } as PosterRuntimeEnv);
    this.#runtime = runtime;
    this.#posterEnv = env;
    // Reuse the SDK's public store reader, including its idempotent schema
    // initialization, rather than coupling this guard to its private SQL table.
    this.#sessionStore = createSqlSessionStore({ sql: ctx.storage.sql, transaction: fn => ctx.storage.transactionSync(fn) });
  }

  async #verifyRegistration(key: SessionKey): Promise<void> {
    const checkIdentity = () => {
      const stored = this.#sessionStore.currentKey(), bound = this.#runtime.registration?.key;
      if ((stored && !sameKey(stored, key)) || (bound && !sameKey(bound, key))) throw new Error('Poster session belongs to another document');
    };
    checkIdentity();
    const version = await assertKnownPosterDocument(this.#posterEnv, key);
    // Another notify may have arrived while the Platform request was in flight.
    checkIdentity();
    if (this.#runtime.registration && this.#runtime.registration.version !== version) throw new Error('Poster document schema changed during this session');
    this.#runtime.registration = { key: Object.freeze({ ...key }), version };
  }

  override async notify(key: SessionKey, event: OperatorWebhookRequest): Promise<void> {
    await this.#verifyRegistration(key);
    await super.notify(key, event);
  }

  override async alarm(): Promise<void> {
    const key = this.#sessionStore.currentKey();
    if (!key) return;
    // Pending rounds may predate this deployment. Preserve their stored state,
    // but do not claim, decode or execute an unknown registration in this build.
    await this.#verifyRegistration(key);
    await super.alarm();
  }
}

export default {
  async fetch(request: Request, env: PosterOperatorBindings): Promise<Response> {
    return await posterOperatorHttp(request, env) ?? new Response(null, { status: 404 });
  },
};
