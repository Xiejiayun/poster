/** Private browser diagnostics must never retain URL credentials or payloads. */
export function sanitizeDiagnosticUrl(value: string): string {
  if (!value) return '';
  const opaque = value.trim().match(/^(blob|data):/i);
  if (opaque) return `${opaque[1].toLowerCase()}:[redacted]`;
  try {
    const url = new URL(value);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return `${url.protocol}//${url.host}${url.pathname}`;
    if (url.href === 'about:blank' || url.href === 'about:srcdoc') return url.href;
    return `${url.protocol}[redacted]`;
  } catch { return '[unparseable-url]'; }
}

export function sanitizeDiagnosticText(value: string): string {
  // Opaque payloads may contain spaces. Drop the remainder of that line rather
  // than risk retaining part of a data URL in console/error text.
  return value.replace(/\b(?:blob|data):[^\r\n]*/gi, url => `${url.slice(0, url.indexOf(':')).toLowerCase()}:[redacted]`)
    .replace(/\b(?:https?|wss?):[^\s"'<>]+/gi, sanitizeDiagnosticUrl);
}

export const diagnosticTime = () => ({ at: new Date().toISOString(), monotonicMs: performance.now() });

/** Bound diagnostic collection only; acceptance waits and assertions are unchanged. */
export async function boundedDiagnostic<T>(work: () => Promise<T>, timeoutMs = 5_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(work), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Private diagnostic capture timed out')), timeoutMs);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** A failed screenshot, detached frame, or diagnostic sink must not replace the test error. */
export async function withFailureDiagnostics<T>(work: () => Promise<T>, capture: (error: unknown) => Promise<void>, captureFailed: (error: unknown) => void): Promise<T> {
  try { return await work(); }
  catch (error) {
    const [result] = await Promise.allSettled([Promise.resolve().then(() => capture(error))]);
    if (result.status === 'rejected') {
      // Recording is best effort when the diagnostic filesystem/sink also fails.
      await Promise.allSettled([Promise.resolve().then(() => captureFailed(result.reason))]);
    }
    throw error;
  }
}
