export async function copyTextToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Some browsers hide the Clipboard API, or reject it, outside a secure or
    // user-activated context. Fall through to the legacy selection path.
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";

  try {
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

/** Title on the first line, URL on the next, so one paste drops both into chat. */
export function formatLinkWithTitle(title: string | undefined, url: string) {
  const trimmed = title?.trim();
  return trimmed ? `${trimmed}\n${url}` : url;
}
