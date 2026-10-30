/** Canvas shortcuts must never take native editing or activation keys from controls. */
export function isNativeTextInput(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]');
}
export function isNativeInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input,textarea,select,button,a[href],summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="checkbox"],[role="slider"],[role="switch"],[role="combobox"]');
}
export function ownsWorkspaceKeyboard(event: { target: EventTarget | null; defaultPrevented: boolean; isComposing?: boolean; keyCode?: number }, workspace: HTMLElement | null): boolean {
  const target = event.target;
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !!workspace && target instanceof Element && workspace.contains(target)
    && !isNativeInteractive(target) && !target.closest('[inert],[data-editor-panel],[role="dialog"],[role="alertdialog"]');
}

export function ownsWorkspaceClipboard(event: ClipboardEvent, workspace: HTMLElement | null): boolean {
  const document = workspace?.ownerDocument;
  // Firefox can target an old collapsed selection in body or a resource panel
  // even when the canvas has focus. Clipboard ownership follows current focus.
  return !!document?.hasFocus() && ownsWorkspaceKeyboard({ target: document.activeElement, defaultPrevented: event.defaultPrevented }, workspace);
}
