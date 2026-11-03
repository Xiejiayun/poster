import assert from 'node:assert/strict';
import type { FrameLocator } from 'playwright';

/** A failed Host save must surface as that failure, not a 90-second wait for a
 * version that was never committed. The caller still verifies the Host version. */
export async function waitForSavedVersion(editor: FrameLocator, expected: number): Promise<void> {
  assert(Number.isSafeInteger(expected) && expected >= 0);
  const formal = editor.locator(`[data-testid="poster-editor"][data-version="${expected}"]`);
  const status = editor.locator('#poster-save-state');
  const failed = status.filter({ hasText: /保存失败|版本冲突/ });
  await formal.or(failed).first().waitFor({ timeout: 90000 });
  // The formal version can appear before the post-commit draft flush completes.
  await editor.locator('[data-testid="save-version"]:not(:disabled)').waitFor();
  const message = await status.innerText();
  assert(!/保存失败|版本冲突/.test(message), `Host save did not complete: ${message}`);
  await formal.waitFor({ timeout: 90000 });
  await editor.locator('canvas').first().waitFor({ timeout: 90000 });
}
