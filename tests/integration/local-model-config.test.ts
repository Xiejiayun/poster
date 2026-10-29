import { describe, expect, it, vi } from 'vitest';
import { LOCAL_MODEL_FIXTURE_KEY, LOCAL_MODEL_FIXTURE_NAME, resolveLocalModelConfiguration } from '../../scripts/local-model-config.ts';

describe('explicit local model configuration', () => {
  it('does not read developer model files or environment values in fixture mode', async () => {
    const readConfigured = vi.fn(async () => { throw new Error('Developer configuration must not be read'); });
    const environment = new Proxy({}, { get() { throw new Error('Developer environment must not be read'); } });
    const result = await resolveLocalModelConfiguration({ origin: 'http://127.0.0.1:49123', model: LOCAL_MODEL_FIXTURE_NAME }, environment, readConfigured);
    expect(result).toEqual({ mode: 'local-test-fixture', modelConfigured: false,
      fixture: { provider: 'anthropic', model: LOCAL_MODEL_FIXTURE_NAME },
      bindings: { LLM_PROVIDER: 'anthropic', LLM_API_KEY: LOCAL_MODEL_FIXTURE_KEY,
        LLM_BASE_URL: 'http://127.0.0.1:49123', LLM_MODEL: LOCAL_MODEL_FIXTURE_NAME,
        LLM_TIMEOUT_MS: '30000', LLM_MAX_TOKENS: '4096' } });
    expect(readConfigured).not.toHaveBeenCalled();
  });

  it.each([
    'https://127.0.0.1:49123', 'http://localhost:49123', 'http://192.168.1.1:49123',
    'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:49123/v1', 'http://127.0.0.1:49123/',
    'http://user:password@127.0.0.1:49123', 'http://127.0.0.1:49123?x=1',
    'http://127.0.0.1:49123#fixture', 'http://127.1:49123', 'not-an-origin',
  ])('rejects a noncanonical or nonlocal test origin without reading configuration: %s', async origin => {
    const readConfigured = vi.fn(async () => ({}));
    await expect(resolveLocalModelConfiguration({ origin, model: LOCAL_MODEL_FIXTURE_NAME }, {}, readConfigured)).rejects.toThrow('Local model fixture');
    expect(readConfigured).not.toHaveBeenCalled();
  });

  it('rejects a fixture masquerading as an external model', async () => {
    await expect(resolveLocalModelConfiguration({ origin: 'http://127.0.0.1:49123', model: 'external' as typeof LOCAL_MODEL_FIXTURE_NAME }, {}, async () => ({}))).rejects.toThrow('explicit test model');
  });

  it('preserves environment precedence and ordinary development configuration', async () => {
    const readConfigured = vi.fn(async () => ({ LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'file-test-value', LLM_MODEL: 'file-model', UNRELATED: 'ignored' }));
    const result = await resolveLocalModelConfiguration(undefined, { LLM_API_KEY: 'environment-test-value', LLM_BASE_URL: 'http://127.0.0.1:3000', UNRELATED: 'ignored' }, readConfigured);
    expect(result).toEqual({ mode: 'configured', modelConfigured: true, bindings: {
      LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'environment-test-value', LLM_MODEL: 'file-model', LLM_BASE_URL: 'http://127.0.0.1:3000' } });
    expect(readConfigured).toHaveBeenCalledOnce();
    expect(await resolveLocalModelConfiguration(undefined, {}, async () => ({}))).toEqual({ mode: 'unconfigured', modelConfigured: false, bindings: {} });
  });
});
