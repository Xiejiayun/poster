/** Copy through the browser's native text selection inside a user clipboard event.
 * Windows WebKit accepts ClipboardEvent.setData but can paste an empty string.
 * A temporary textarea uses the same native path as copying ordinary text.
 */
export function writeNativeClipboardText(document: Document, payload: string): void {
  const active = document.activeElement;
  const selection = document.getSelection();
  const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, index) => selection!.getRangeAt(index).cloneRange());
  const input = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const inputSelection = input ? { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection } : null;
  const textarea = document.createElement('textarea');
  textarea.value = payload;
  textarea.readOnly = true;
  textarea.tabIndex = -1;
  textarea.setAttribute('aria-label', '复制所选元素');
  textarea.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  let nativeCopy: ClipboardEvent | undefined;
  const observe = (event: ClipboardEvent) => { if (document.activeElement === textarea && event.isTrusted) nativeCopy = event; };
  document.addEventListener('copy', observe, true);
  try {
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    if (document.activeElement !== textarea || textarea.selectionStart !== 0 || textarea.selectionEnd !== payload.length
      || !document.execCommand('copy') || !nativeCopy || nativeCopy.defaultPrevented) {
      throw new Error('写入剪贴板失败，原内容已保留');
    }
  } finally {
    document.removeEventListener('copy', observe, true);
    textarea.remove();
    if (active instanceof HTMLElement && active.isConnected) active.focus({ preventScroll: true });
    selection?.removeAllRanges();
    for (const range of ranges) selection?.addRange(range);
    if (input?.isConnected && inputSelection && inputSelection.start !== null && inputSelection.end !== null) {
      input.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction ?? undefined);
    }
  }
}
