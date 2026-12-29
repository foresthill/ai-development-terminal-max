// The strip under an iframe browser's URL bar: says the page may refuse to be embedded, and offers
// the user's real Chrome (same as Alt+Shift+B) instead.
//
// It is always visible, not shown on failure: a page can't tell from script whether a cross-origin
// iframe was refused (X-Frame-Options / CSP frame-ancestors) — `load` fires either way. It also can't
// sit BEHIND the iframe, because an engine may paint its own opaque error page over it.
import { t } from "./i18n";

/// What the URL bar's text means as an address: bare hosts get http://. "" when there is nothing to open.
export function browserUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : "http://" + v;
}

/// `data-i18n` on both labels lets a language switch relabel tabs that are already open.
export function createBrowserNotice(onOpenChrome: () => void): HTMLElement {
  const el = document.createElement("div");
  el.className = "browser-notice";
  const msg = document.createElement("span");
  msg.className = "browser-notice-msg";
  msg.dataset.i18n = "browser.blocked";
  msg.textContent = t("browser.blocked");
  const btn = document.createElement("button");
  btn.className = "browser-notice-btn";
  btn.dataset.i18n = "browser.openChrome";
  btn.textContent = t("browser.openChrome");
  btn.dataset.i18nTitle = "browser.openChromeTip";
  btn.title = t("browser.openChromeTip");
  btn.addEventListener("mousedown", (e) => e.stopPropagation());
  btn.addEventListener("click", onOpenChrome);
  el.append(msg, btn);
  return el;
}
