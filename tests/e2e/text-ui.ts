import type { FrameLocator } from 'playwright';

/** Use the actual v4 edit transaction; opening/reading never commits a change. */
export async function openRichText(view: FrameLocator) {
  await view.getByRole('button', { name: '编辑富文本与弧文…', exact: true }).click();
  const dialog = view.getByRole('dialog', { name: '富文本编辑', exact: true });
  await dialog.waitFor();
  return dialog;
}
export async function finishRichText(view: FrameLocator) {
  await view.getByRole('dialog', { name: '富文本编辑', exact: true }).getByRole('button', { name: '完成编辑', exact: true }).click();
  await view.getByRole('dialog', { name: '富文本编辑', exact: true }).waitFor({ state: 'hidden' });
}
export async function replaceSelectedText(view: FrameLocator, value: string) {
  const dialog = await openRichText(view);
  await dialog.getByLabel('富文本内容', { exact: true }).fill(value);
  await finishRichText(view);
}
export async function readSelectedText(view: FrameLocator) {
  const dialog = await openRichText(view);
  const value = await dialog.getByLabel('富文本内容', { exact: true }).inputValue();
  await dialog.getByRole('button', { name: '取消富文本编辑', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  return value;
}
