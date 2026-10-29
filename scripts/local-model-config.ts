export const LOCAL_MODEL_FIXTURE_NAME = 'poster-m6-explicit-model-fixture';
export const LOCAL_MODEL_FIXTURE_KEY = 'poster-m6-local-fixture-only';

export interface LocalModelFixture {
  /** An explicitly owned HTTP server on the local IPv4 loopback interface. */
  origin: string;
  model: typeof LOCAL_MODEL_FIXTURE_NAME;
}

export interface LocalModelConfiguration {
  mode: 'configured' | 'unconfigured' | 'local-test-fixture';
  /** False for fixtures: a test key is not an external model credential. */
  modelConfigured: boolean;
  bindings: Record<string, string>;
  fixture?: { provider: 'anthropic'; model: typeof LOCAL_MODEL_FIXTURE_NAME };
}

const modelSettings = [
  'LLM_PROVIDER', 'LLM_API_KEY', 'LLM_BASE_URL', 'LLM_MODEL', 'LLM_TIMEOUT_MS',
  'LLM_MAX_TOKENS', 'ANTHROPIC_API_KEY', 'ANTHROPIC_API_BASE', 'ANTHROPIC_MODELS',
] as const;

/** Local test runs use their own explicit model fixture without consulting a
 * developer's model settings or files. Normal development keeps the existing
 * environment-over-file behavior. No credential enters registration metadata. */
export async function resolveLocalModelConfiguration(
  fixture: LocalModelFixture | undefined,
  environment: Readonly<Record<string, string | undefined>>,
  readConfigured: () => Promise<Record<string, string>>,
): Promise<LocalModelConfiguration> {
  if (fixture !== undefined) {
    let url: URL;
    try { url = new URL(fixture.origin); }
    catch { throw new Error('Local model fixture requires a canonical IPv4 loopback HTTP origin.'); }
    if (fixture.model !== LOCAL_MODEL_FIXTURE_NAME || url.protocol !== 'http:'
      || url.hostname !== '127.0.0.1' || !url.port || Number(url.port) < 1 || url.username || url.password
      || url.search || url.hash || url.pathname !== '/' || fixture.origin !== url.origin) {
      throw new Error('Local model fixture requires a canonical IPv4 loopback HTTP origin and the explicit test model.');
    }
    return {
      mode: 'local-test-fixture', modelConfigured: false,
      fixture: { provider: 'anthropic', model: LOCAL_MODEL_FIXTURE_NAME },
      bindings: {
        LLM_PROVIDER: 'anthropic', LLM_API_KEY: LOCAL_MODEL_FIXTURE_KEY,
        LLM_BASE_URL: url.origin, LLM_MODEL: LOCAL_MODEL_FIXTURE_NAME,
        LLM_TIMEOUT_MS: '30000', LLM_MAX_TOKENS: '4096',
      },
    };
  }
  const configured = await readConfigured();
  const bindings = Object.fromEntries(modelSettings.flatMap(name => {
    const value = environment[name] ?? configured[name]; return value ? [[name, value]] : [];
  }));
  const modelConfigured = Boolean(bindings.LLM_API_KEY || bindings.ANTHROPIC_API_KEY);
  return { mode: modelConfigured ? 'configured' : 'unconfigured', modelConfigured, bindings };
}
