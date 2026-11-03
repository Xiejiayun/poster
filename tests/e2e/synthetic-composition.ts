import assert from 'node:assert/strict';
import type { Locator } from 'playwright';

/** An explicit DOM composition fixture, not a physical IME. Playwright fill()
 * completes its own native composition in Firefox, so it cannot update the
 * value while keeping this deliberately unfinished transaction open. */
export async function beginSyntheticComposition(input: Locator, value: string): Promise<void> {
  await input.focus();
  await input.evaluate((node, text) => {
    if (!(node instanceof HTMLTextAreaElement) && !(node instanceof HTMLInputElement))
      throw new Error('Synthetic composition requires a native text control');
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (!setValue) throw new Error('Native text value setter is unavailable');
    const composition = { bubbles: true, composed: true };
    node.dispatchEvent(new CompositionEvent('compositionstart', { ...composition, data: '' }));
    node.dispatchEvent(new CompositionEvent('compositionupdate', { ...composition, data: text }));
    if (!node.dispatchEvent(new InputEvent('beforeinput', { ...composition, cancelable: true, data: text, inputType: 'insertCompositionText', isComposing: true })))
      throw new Error('Synthetic composition input was rejected');
    // Use the native setter so React observes the ensuing input event through
    // its ordinary change handler. Do not touch editor/session state directly.
    setValue.call(node, text);
    node.setSelectionRange(text.length, text.length);
    node.dispatchEvent(new InputEvent('input', { ...composition, data: text, inputType: 'insertCompositionText', isComposing: true }));
  }, value);
  assert.equal(await input.inputValue(), value, 'Pending synthetic composition retains its native control value');
}
