import type { ChromeMessage, ChromeMessageResponse, FetchResponse } from '@/types';
import { Annotations } from '@/core/annotations';
import { HoverCard } from '@/core/card';
import { contentRoot, pageSummary } from '@/core/sources';
import { ENABLED_KEY } from '@/utils/constants';
import { sourceSnapshot } from '@/core/sourceSnapshot';
import { isSupportedUrl } from '@/utils/network';

let annotations: Annotations | null = null;
let card: HoverCard | null = null;
let enabled = false;
let scheduled = 0;
let pending: Generator<void> | undefined;
let edit: MutationRecord | undefined;
const SCAN_BUDGET_MS = 24;
const style = document.createElement('style');
// mirror SSO's first/last-child table spacing only where our spans displace a table.
// the site's last-child rule wins when the table is its parent's only element.
style.textContent = `.skill-hunter-reference[data-skill-hunter-reference] { text-decoration-line: underline !important; text-decoration-style: dotted !important; text-decoration-color: #a12830 !important; text-underline-offset: 3px !important; cursor: help; }
.skill-hunter-reference[data-skill-hunter-reference]:focus-visible { outline: 2px solid #a12830; outline-offset: 2px; }
#legisContent .p2_1:nth-child(1 of :not([data-skill-hunter-reference])):not(:first-child):not(:last-child) > tbody > tr > td {
  padding-top: 0.1in;
}
#legisContent .p2_1:nth-last-child(1 of :not([data-skill-hunter-reference])):not(:last-child) > tbody > tr > td {
  padding-top: 0.05in;
  padding-bottom: 0.1in;
}`;
function scan(): void {
  scheduled = 0;
  if (!enabled) return;
  observer.disconnect();
  const root = contentRoot(document);
  if (annotations && annotations.root !== root) {
    pending = undefined;
    edit = undefined;
    card?.destroy();
    card = null;
    annotations.clear();
    annotations = null;
  }
  if (root && !annotations) {
    annotations = new Annotations(root, location.href);
    card = new HoverCard(annotations, location.href);
  }
  try {
    pending = annotations?.scan(performance.now() + SCAN_BUDGET_MS, pending, edit);
    edit = undefined;
    card?.setScanning(!!pending);
    if (pending) scheduled = window.setTimeout(scan, 0);
    else card?.refresh();
  } finally {
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ['id', 'href', 'name', 'class', 'hidden', 'aria-hidden', 'contenteditable'],
    });
  }
}
const observer = new MutationObserver((changes) => {
  const root = annotations?.root;
  if (root?.isConnected && !changes.some(({ target }) => root.contains(target))) return;
  if (!root && !contentRoot(document)) return;
  edit = !scheduled && changes.length === 1 ? changes[0] : undefined;
  // a continuation holds live text nodes and a snapshot of the old document's targets.
  window.clearTimeout(scheduled);
  pending = undefined;
  card?.setScanning(true);
  // SSO replaces a loading marker between chunks. allow partial pages to settle if a request stalls.
  const loading = root?.id === 'legisContent' && root.querySelector('.ajax-loading');
  scheduled = window.setTimeout(scan, loading ? 750 : 120);
});
function applyEnabled(value: boolean): void {
  enabled = value;
  window.clearTimeout(scheduled);
  scheduled = 0;
  pending = undefined;
  edit = undefined;
  if (value) {
    if (!style.isConnected) document.head.append(style);
    scan();
  } else {
    observer.disconnect();
    card?.destroy();
    card = null;
    annotations?.clear();
    annotations = null;
    style.remove();
  }
}
chrome.runtime.onMessage.addListener(
  (
    message: { action?: string; section?: string },
    sender,
    respond: (response: FetchResponse) => void
  ) => {
    if (message.action !== 'get_source_document' || sender.id !== chrome.runtime.id || sender.tab)
      return false;
    void sourceSnapshot(document, location.href, 15000, message.section).then(respond);
    return true;
  }
);
chrome.runtime.onMessage.addListener(
  (message: ChromeMessage, _sender, respond: (response: ChromeMessageResponse) => void) => {
    if (message.action === 'check_supported_page') {
      respond({ status: 'success', supportedPage: isSupportedUrl(location.href), enabled });
      return false;
    }
    if (message.action === 'get_page_summary') {
      respond({ status: 'success', enabled, pageSummary: pageSummary(document, location.href) });
      return false;
    }
    return false;
  }
);
let settingChanged = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ENABLED_KEY in changes) {
    settingChanged = true;
    applyEnabled(changes[ENABLED_KEY]?.newValue === true);
  }
});
void chrome.storage.local
  .get(ENABLED_KEY)
  .then((settings) => {
    if (!settingChanged) applyEnabled(settings[ENABLED_KEY] === true);
  })
  .catch(() => {
    if (!settingChanged) applyEnabled(false);
  });
