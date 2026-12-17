/**
 * Best-effort copy to the clipboard, client-side only.
 *
 * Tries the async Clipboard API first, then falls back to a hidden textarea +
 * `document.execCommand("copy")` for older iOS Safari / in-app browsers and
 * insecure contexts where `navigator.clipboard` is missing or throws. Resolves
 * `true` only when one of them reports success; never throws.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    // Off-screen but still selectable; 16px avoids the iOS zoom-on-focus.
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.fontSize = "16px";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Like `copyText`, for text that is still on its way (a claim link being made).
 * The write starts now, inside the tap, which Safari needs and which holds even
 * if a new tab takes the focus before the text arrives. Where `ClipboardItem`
 * can't take a promise, it copies once the text is there. Resolves `false` if
 * the text never comes; never throws.
 */
export async function copyTextLater(text: Promise<string>): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) }),
      ]);
      return true;
    } catch {
      /* fall through: copy once the text is there */
    }
  }
  try {
    return await copyText(await text);
  } catch {
    return false;
  }
}
