import { createContext, useContext, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';

export type DialogCloseReason = 'escape' | 'backdrop';
type Target = () => HTMLElement | null;
export interface DialogFocusOptions {
  container: RefObject<HTMLElement | null>;
  initialFocus?: Target;
  returnFocus?: Target;
  fallbackFocus?: Target;
  canDismiss?: boolean | (() => boolean);
  onRequestClose(reason: DialogCloseReason): void;
}
export const DialogFocusContext = createContext<{ fallbackFocus?: Target; returnFocus?: Target }>({});
export const DialogFocusProvider = DialogFocusContext.Provider;
export function isVisibleFocusTarget(node: HTMLElement | null): node is HTMLElement {
  if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]') || node.matches(':disabled,[aria-disabled="true"]') || !node.getClientRects().length) return false;
  // Replacing one queued modal with another can temporarily make body active.
  // Only accept targets that can receive focus, so that handoff uses the fallback.
  if (node.matches('body,html') || (node.tabIndex < 0 && !node.hasAttribute('tabindex') && !node.isContentEditable)) return false;
  const style = getComputedStyle(node);
  if (style.visibility === 'hidden' || style.display === 'none') return false;
  const details = node.closest('details:not([open])');
  return !details || node === details.querySelector(':scope > summary') || !!details.querySelector(':scope > summary')?.contains(node);
}
export function dialogTabStops(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('button,input,textarea,select,a[href],summary,[tabindex],[contenteditable="true"]')]
    .filter(node => node.tabIndex >= 0 && isVisibleFocusTarget(node));
}
/** Focus and dismissal requests only. Each caller retains its transaction/cancel/release policy. */
export function useDialogFocus(options: DialogFocusOptions) {
  const context = useContext(DialogFocusContext), latest = useRef(options), defaults = useRef(context);
  const composing = useRef(false);
  latest.current = options; defaults.current = context;
  useLayoutEffect(() => {
    const node = options.container.current;
    if (!node) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initial = latest.current.initialFocus?.();
    (isVisibleFocusTarget(initial ?? null) ? initial : node)?.focus();
    const recover = () => {
      const active = document.activeElement;
      if (!node.contains(active) || !(active instanceof HTMLElement) || !isVisibleFocusTarget(active)) node.focus();
    };
    const observer = new MutationObserver(recover);
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert', 'style', 'class', 'open'] });
    document.addEventListener('focusin', recover);
    const compositionStart = () => { composing.current = true; }, compositionEnd = () => { composing.current = false; };
    node.addEventListener('compositionstart', compositionStart); node.addEventListener('compositionend', compositionEnd);
    return () => {
      observer.disconnect(); document.removeEventListener('focusin', recover);
      node.removeEventListener('compositionstart', compositionStart); node.removeEventListener('compositionend', compositionEnd);
      // The Editor removes background inert in the same commit before restoring focus.
      queueMicrotask(() => {
        const preferred = latest.current.returnFocus?.() ?? defaults.current.returnFocus?.() ?? opener;
        const fallback = latest.current.fallbackFocus?.() ?? defaults.current.fallbackFocus?.();
        (isVisibleFocusTarget(preferred ?? null) ? preferred : isVisibleFocusTarget(fallback ?? null) ? fallback : null)?.focus();
      });
    };
  }, [options.container]);
  const request = (reason: DialogCloseReason) => {
    const allowed = latest.current.canDismiss;
    if (typeof allowed === 'function' ? allowed() : allowed !== false) latest.current.onRequestClose(reason);
  };
  return {
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.defaultPrevented || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); request('escape'); }
      if (event.key !== 'Tab') return;
      const node = latest.current.container.current; if (!node) return;
      const items = dialogTabStops(node), active = document.activeElement;
      if (!items.length) { event.preventDefault(); node.focus(); }
      else if (!items.includes(active as HTMLElement) || (event.shiftKey ? active === items[0] : active === items.at(-1))) {
        event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    },
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.target !== event.currentTarget || event.defaultPrevented) return;
      // The backdrop disappears during this event; its default focus action must
      // not move focus to body after the unmount cleanup restores the opener.
      event.preventDefault();
      if (!composing.current) request('backdrop');
    },
  };
}
