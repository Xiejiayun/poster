import { describe, expect, it, vi } from 'vitest';
import { boundedDiagnostic, sanitizeDiagnosticText, sanitizeDiagnosticUrl, withFailureDiagnostics } from '../e2e/m6-private-diagnostics.js';

describe('M6 private browser diagnostics', () => {
  it.each([
    ['https://user:password@example.test:9443/view/font.js?token=secret#credential', 'https://example.test:9443/view/font.js'],
    ['http://127.0.0.1:8995/api/documents/doc-1/events?cursor=secret', 'http://127.0.0.1:8995/api/documents/doc-1/events'],
    ['wss://user:password@example.test/socket?key=secret#fragment', 'wss://example.test/socket'],
    ['blob:https://user:password@example.test/private-id?secret', 'blob:[redacted]'],
    ['DATA:text/plain,credential with spaces', 'data:[redacted]'],
    ['file:///C:/Users/private/file?secret', 'file:[redacted]'],
    ['not a URL with secret', '[unparseable-url]'],
    ['about:blank', 'about:blank'],
    ['', ''],
  ])('sanitizes %s without leaking payloads', (input, expected) => expect(sanitizeDiagnosticUrl(input)).toBe(expected));

  it('redacts URL credentials and opaque payloads embedded in errors while retaining the network code', () => {
    const text = 'net::ERR_NO_BUFFER_SPACE https://user:password@example.test/font.js?token=secret#key\n' +
      'failed data:text/plain,private payload with spaces\nblob:https://example.test/secret-id';
    expect(sanitizeDiagnosticText(text)).toBe('net::ERR_NO_BUFFER_SPACE https://example.test/font.js\nfailed data:[redacted]\nblob:[redacted]');
    for (const unchanged of [" Note that 'script-src' was not explicitly set, so 'default-src' is used as a fallback.", 'Failed to load resource: the server responded with a status of 409 (Conflict)']) {
      expect(sanitizeDiagnosticText(unchanged)).toBe(unchanged);
    }
  });

  it('preserves the original failure identity when capture and its error sink fail', async () => {
    const original = new Error('editor v2 timeout'), captureError = new Error('page already closed');
    const sink = vi.fn(() => { throw new Error('diagnostic write failed'); });
    await expect(withFailureDiagnostics(async () => { throw original; }, async observed => {
      expect(observed).toBe(original); throw captureError;
    }, sink)).rejects.toBe(original);
    expect(sink).toHaveBeenCalledExactlyOnceWith(captureError);
  });

  it('keeps successful work unchanged and does not collect failure artifacts', async () => {
    const capture = vi.fn(), sink = vi.fn();
    const value = { savedVersion: 2 };
    await expect(withFailureDiagnostics(async () => value, capture, sink)).resolves.toBe(value);
    expect(capture).not.toHaveBeenCalled(); expect(sink).not.toHaveBeenCalled();
  });

  it('bounds a stuck capture and still rejects with the original acceptance error', async () => {
    vi.useFakeTimers();
    try {
      const original = new Error('fresh readiness timeout'), sink = vi.fn();
      const run = withFailureDiagnostics(async () => { throw original; }, () => boundedDiagnostic(() => new Promise<never>(() => undefined), 50), sink);
      const assertion = expect(run).rejects.toBe(original);
      await vi.advanceTimersByTimeAsync(50); await assertion;
      expect(sink).toHaveBeenCalledOnce(); expect(sink.mock.calls[0][0].message).toBe('Private diagnostic capture timed out');
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
