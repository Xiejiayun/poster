import type { Locator, Page } from 'playwright';

/** Read the system clipboard by pasting into a real top-level native control.
 * Native copy defaults need not expose their text on the original copy event.
 */
export async function readNativeClipboardText(page: Page, returnFocus: Locator): Promise<string> {
  try {
    const textarea = await page.evaluateHandle(() => {
      const input = document.createElement('textarea');
      input.setAttribute('aria-label', 'Read native clipboard for verification');
      input.style.cssText = 'position:fixed;left:0;top:0;width:240px;height:40px;z-index:2147483647;';
      document.body.appendChild(input);
      return input;
    });
    try {
      await page.bringToFront();
      await textarea.click();
      await textarea.press('Control+v');
      return await textarea.inputValue();
    } finally {
      try { await textarea.evaluate(input => input.remove()); }
      finally { await textarea.dispose(); }
    }
  } finally {
    // Restore the canvas inside the opaque iframe, not only its top-level frame.
    await returnFocus.focus();
  }
}
