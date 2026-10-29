import assert from 'node:assert/strict';
import type { FrameLocator } from 'playwright';

/** Ordinary export regression callers expect one file; multi-batch acceptance
 * exercises and captures every file separately in the M5 feature tests. */
export async function confirmSinglePdfDownload(editor: FrameLocator): Promise<void> {
  const dialog = editor.getByRole('dialog', { name: 'PDF 导出预检', exact: true });
  await dialog.waitFor();
  const confirm = dialog.getByRole('button', { name: /^确认并下载全部 \d+ 个 PDF$/ });
  await confirm.waitFor({ timeout: 90_000 });
  assert.equal(await confirm.textContent(), '确认并下载全部 1 个 PDF', 'This regression fixture must produce exactly one confirmed PDF');
  await confirm.click();
}
export async function finishSinglePdfDownload(editor: FrameLocator): Promise<void> {
  const dialog = editor.getByRole('dialog', { name: 'PDF 导出预检', exact: true });
  await dialog.getByRole('status').filter({ hasText: 'PDF 导出完成' }).waitFor({ timeout: 90_000 });
  assert.match(await dialog.getByRole('status').textContent() ?? '', /已完成 1\/1 个文件/);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
}
